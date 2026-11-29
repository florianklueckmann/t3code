import EventKit
import Foundation

@MainActor
final class EventKitStore: CalendarStore {
    private lazy var store = EKEventStore()

    var authorization: CalendarAuthorization {
        switch EKEventStore.authorizationStatus(for: .event) {
        case .notDetermined: return .notDetermined
        case .restricted: return .restricted
        case .denied: return .denied
        case .writeOnly: return .writeOnly
        case .fullAccess: return .fullAccess
        @unknown default: return .unknown
        }
    }

    func requestFullAccess() async throws {
        _ = try await store.requestFullAccessToEvents()
    }

    func calendars() throws -> [CalendarDetails] {
        guard authorization == .fullAccess else { throw CalendarError.notAuthorized }
        return store.calendars(for: .event).map {
            CalendarDetails(
                id: $0.calendarIdentifier, title: $0.title, sourceName: $0.source.title,
                writable: isWritable($0)
            )
        }
    }

    func events(in query: EventQuery) throws -> [CalendarEvent] {
        guard authorization == .fullAccess else { throw CalendarError.notAuthorized }
        let calendars = query.calendarIDs.compactMap { store.calendar(withIdentifier: $0) }
        guard calendars.count == query.calendarIDs.count else { throw CalendarError.unknownCalendar }
        // EventKit expands recurring events into occurrences when matching a date predicate, and
        // shortens spans over four years; reads stay far below that at 92 days.
        let predicate = store.predicateForEvents(withStart: query.start, end: query.end, calendars: calendars)
        guard authorization == .fullAccess else { throw CalendarError.notAuthorized }
        return store.events(matching: predicate).compactMap { event in
            guard var snapshot = snapshot(event) else { return nil }
            if query.details { snapshot.loadDetails = { Self.details(of: event) } }
            return snapshot
        }
    }

    func mutate(_ mutation: CalendarMutation) throws -> CalendarEvent? {
        guard authorization == .fullAccess else { throw CalendarError.notAuthorized }
        switch mutation {
        case .create(let calendarId, let marker, let title, let range, let fields, let rule):
            let calendar = try writableCalendar(calendarId)
            let event = EKEvent(eventStore: store)
            event.calendar = calendar
            event.title = title
            event.notes = OwnershipNote.notes(fields.notes ?? "", markers: [marker])
            setTime(range, on: event)
            apply(fields, to: event)
            if let rule {
                guard let recurrence = rule.rule(in: .current) else { throw CalendarError.invalidRequest }
                event.recurrenceRules = [recurrence]
            }
            try store.save(event, span: mutation.span, commit: true)
            guard let saved = snapshot(event) else { throw CalendarError.storeUnavailable }
            return saved
        case .update(let calendarId, let target, let title, let range, let fields):
            let event = try event(in: writableCalendar(calendarId), matching: target)
            if let range {
                guard range.allDay == event.isAllDay else { throw CalendarError.invalidRequest }
                setTime(range, on: event)
            }
            if let title { event.title = title }
            if let notes = fields.notes {
                event.notes = OwnershipNote.notes(notes, markers: OwnershipNote.markers(in: event.notes))
            }
            apply(fields, to: event)
            try store.save(event, span: mutation.span, commit: true)
            guard let saved = snapshot(event) else { throw CalendarError.storeUnavailable }
            return saved
        case .delete(let calendarId, let target):
            let event = try event(in: writableCalendar(calendarId), matching: target)
            try store.remove(event, span: mutation.span, commit: true)
            return nil
        }
    }

    /// Location and reminders; notes go through `OwnershipNote` to keep the marker.
    private func apply(_ fields: CalendarMutation.Fields, to event: EKEvent) {
        if let location = fields.location {
            event.location = location.isEmpty ? nil : location
        }
        if let alarms = fields.alarms {
            event.alarms = alarms.isEmpty ? nil : alarms
        }
    }

    private func isWritable(_ calendar: EKCalendar) -> Bool {
        calendar.allowsContentModifications && !calendar.isSubscribed && calendar.type != .birthday
    }

    private func writableCalendar(_ id: String) throws -> EKCalendar {
        guard let calendar = store.calendar(withIdentifier: id) else { throw CalendarError.unknownCalendar }
        guard isWritable(calendar) else { throw CalendarError.readOnlyCalendar }
        return calendar
    }

    private func snapshot(_ event: EKEvent) -> CalendarEvent? {
        guard let start = event.startDate, let end = event.endDate, let calendar = event.calendar else {
            return nil
        }
        return CalendarEvent(
            title: event.title ?? "",
            calendar: CalendarSummary(id: calendar.calendarIdentifier, title: calendar.title),
            start: start, end: end, allDay: event.isAllDay,
            itemID: event.calendarItemIdentifier, occurrenceDate: event.occurrenceDate,
            timeZone: TimeZone.current, lastModifiedAt: event.lastModifiedDate
        )
    }

    private func event(in calendar: EKCalendar, matching target: CalendarMutation.Target) throws -> EKEvent {
        // The occurrence hint finds the same event without exporting native EventKit identifiers.
        let anchor = target.start
        let predicate = store.predicateForEvents(
            withStart: anchor.addingTimeInterval(-60), end: anchor.addingTimeInterval(60), calendars: [calendar]
        )
        let matching = store.events(matching: predicate).filter { candidate in
            candidate.calendar?.calendarIdentifier == calendar.calendarIdentifier &&
                snapshot(candidate)?.reference == target.reference
        }
        guard matching.count == 1, let event = matching.first else { throw CalendarError.eventNotFound }
        // An occurrence of a series is written alone (`.thisEvent`); events with guests never.
        guard !event.hasAttendees, event.organizer == nil else { throw CalendarError.unsupportedEvent }
        guard snapshot(event)?.revision == target.revision else { throw CalendarError.eventChanged }
        if target.checksOwnership,
           !OwnershipNote.owns(
               target, notes: event.notes, partOfSeries: event.hasRecurrenceRules || event.isDetached
           ) {
            throw CalendarError.eventNotOwned
        }
        return event
    }

    private static func details(of event: EKEvent) -> EventDetails {
        EventDetails(
            location: event.location, url: event.url,
            organizer: event.organizer.map { EventPerson(name: $0.name, email: email(of: $0)) },
            attendees: (event.attendees ?? []).map {
                EventAttendee(name: $0.name, email: email(of: $0), status: status(of: $0))
            },
            notes: event.notes,
            reminders: (event.alarms ?? []).compactMap { alarm in
                alarm.absoluteDate == nil ? Int((-alarm.relativeOffset / 60).rounded()) : nil
            }
        )
    }

    private static func email(of participant: EKParticipant) -> String? {
        let url = participant.url
        guard url.scheme?.lowercased() == "mailto" else { return nil }
        let address = String(url.absoluteString.dropFirst("mailto:".count))
        let decoded = address.removingPercentEncoding ?? address
        return decoded.isEmpty ? nil : decoded
    }

    private static func status(of participant: EKParticipant) -> String {
        switch participant.participantStatus {
        case .unknown: return "unknown"
        case .pending: return "pending"
        case .accepted: return "accepted"
        case .declined: return "declined"
        case .tentative: return "tentative"
        case .delegated: return "delegated"
        case .completed: return "completed"
        case .inProcess: return "inProcess"
        @unknown default: return "unknown"
        }
    }

    private func setTime(_ range: CalendarMutation.TimeRange, on event: EKEvent) {
        event.timeZone = range.timeZone
        event.isAllDay = range.allDay
        event.startDate = range.start
        event.endDate = range.end
    }
}
