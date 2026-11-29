import EventKit
import Foundation

enum CalendarMutation: Decodable {
    struct TimeRange: Decodable {
        let start: Date
        let end: Date
        let allDay: Bool
        let timeZone: TimeZone

        private enum CodingKeys: String, CodingKey { case start, end, allDay, timeZone }

        init(from decoder: Decoder) throws {
            let input = try decoder.container(keyedBy: CodingKeys.self)
            guard let start = EventQuery.parseBound(try input.decode(String.self, forKey: .start)),
                  let end = EventQuery.parseBound(try input.decode(String.self, forKey: .end)),
                  start < end, end.timeIntervalSince(start) <= 14 * 24 * 60 * 60,
                  let zone = TimeZone(identifier: try input.decode(String.self, forKey: .timeZone))
            else { throw CalendarError.invalidRequest }
            let allDay = try input.decode(Bool.self, forKey: .allDay)
            if allDay {
                var calendar = Calendar(identifier: .gregorian)
                calendar.timeZone = zone
                guard calendar.startOfDay(for: start) == start,
                      calendar.startOfDay(for: end) == end else { throw CalendarError.invalidRequest }
            }
            self.start = start
            self.end = end
            self.allDay = allDay
            self.timeZone = zone
        }
    }

    struct Target: Decodable {
        let reference: String
        let revision: String
        let start: Date
        let requiredMarker: UUID?
        /// Markers of series the Bot created: any occurrence whose notes carry one counts as owned.
        let seriesMarkers: [UUID]

        private enum CodingKeys: String, CodingKey { case reference, revision, start, requiredMarker, seriesMarkers }

        init(from decoder: Decoder) throws {
            let input = try decoder.container(keyedBy: CodingKeys.self)
            reference = try input.decode(String.self, forKey: .reference)
            revision = try input.decode(String.self, forKey: .revision)
            requiredMarker = try input.decodeIfPresent(UUID.self, forKey: .requiredMarker)
            seriesMarkers = try input.decodeIfPresent([UUID].self, forKey: .seriesMarkers) ?? []
            guard !reference.isEmpty, reference.count <= 128, !revision.isEmpty, revision.count <= 128,
                  seriesMarkers.count <= 100,
                  let start = EventQuery.parseBound(try input.decode(String.self, forKey: .start))
            else { throw CalendarError.invalidRequest }
            self.start = start
        }

        var checksOwnership: Bool { requiredMarker != nil || !seriesMarkers.isEmpty }
    }

    /// Optional event fields. For an update, nil leaves a field as it is and "" or [] clears it.
    struct Fields: Decodable {
        static let maxReminders = 5
        static let maxReminderMinutes = 40_320

        let location: String?
        let notes: String?
        /// Minutes before the start.
        let reminders: [Int]?

        init(location: String? = nil, notes: String? = nil, reminders: [Int]? = nil) {
            self.location = location
            self.notes = notes
            self.reminders = reminders
        }

        private enum CodingKeys: String, CodingKey { case location, notes, reminders }

        init(from decoder: Decoder) throws {
            let input = try decoder.container(keyedBy: CodingKeys.self)
            location = try input.decodeIfPresent(String.self, forKey: .location)
            notes = try input.decodeIfPresent(String.self, forKey: .notes)
            reminders = try input.decodeIfPresent([Int].self, forKey: .reminders)
            guard (location?.count ?? 0) <= 500, (notes?.count ?? 0) <= EventDetails.maxNotesCharacters,
                  (reminders?.count ?? 0) <= Self.maxReminders,
                  reminders?.allSatisfy({ (0...Self.maxReminderMinutes).contains($0) }) ?? true
            else { throw CalendarError.invalidRequest }
        }

        var isEmpty: Bool { location == nil && notes == nil && reminders == nil }

        var alarms: [EKAlarm]? {
            reminders.map { minutes in
                Array(Set(minutes)).sorted().map { EKAlarm(relativeOffset: -Double($0) * 60) }
            }
        }
    }

    /// A simple recurrence rule. A series always ends: after `count` events or on the `until` day.
    struct Repeat: Decodable {
        enum Frequency: String, Decodable { case daily, weekly, monthly, yearly }
        enum Weekday: String, Decodable, CaseIterable {
            case sunday, monday, tuesday, wednesday, thursday, friday, saturday
        }
        enum End: Equatable {
            case count(Int)
            /// The last day, as a local date (YYYY-MM-DD) on this Mac.
            case until(String)
        }

        let frequency: Frequency
        let interval: Int
        let weekdays: [Weekday]
        let end: End

        private enum CodingKeys: String, CodingKey { case frequency, interval, weekdays, count, until }

        init(from decoder: Decoder) throws {
            let input = try decoder.container(keyedBy: CodingKeys.self)
            frequency = try input.decode(Frequency.self, forKey: .frequency)
            interval = try input.decodeIfPresent(Int.self, forKey: .interval) ?? 1
            weekdays = try input.decodeIfPresent([Weekday].self, forKey: .weekdays) ?? []
            let count = try input.decodeIfPresent(Int.self, forKey: .count)
            let until = try input.decodeIfPresent(String.self, forKey: .until)
            guard (1...99).contains(interval), weekdays.isEmpty || frequency == .weekly else {
                throw CalendarError.invalidRequest
            }
            switch (count, until) {
            case (let count?, nil) where (2...366).contains(count): end = .count(count)
            case (nil, let until?) where Self.lastDay(until, in: .current) != nil: end = .until(until)
            default: throw CalendarError.invalidRequest
            }
        }

        func rule(in timeZone: TimeZone) -> EKRecurrenceRule? {
            let recurrenceEnd: EKRecurrenceEnd
            switch end {
            case .count(let count): recurrenceEnd = EKRecurrenceEnd(occurrenceCount: count)
            case .until(let day):
                guard let last = Self.lastDay(day, in: timeZone) else { return nil }
                recurrenceEnd = EKRecurrenceEnd(end: last)
            }
            let frequency: EKRecurrenceFrequency = switch self.frequency {
            case .daily: .daily
            case .weekly: .weekly
            case .monthly: .monthly
            case .yearly: .yearly
            }
            let days = weekdays.isEmpty ? nil : Array(Set(weekdays)).sorted { $0.number < $1.number }.map {
                EKRecurrenceDayOfWeek(EKWeekday(rawValue: $0.number)!)
            }
            return EKRecurrenceRule(
                recurrenceWith: frequency, interval: interval, daysOfTheWeek: days, daysOfTheMonth: nil,
                monthsOfTheYear: nil, weeksOfTheYear: nil, daysOfTheYear: nil, setPositions: nil,
                end: recurrenceEnd
            )
        }

        /// The last second of a local day, so an event that starts that day still occurs.
        static func lastDay(_ value: String, in timeZone: TimeZone) -> Date? {
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.calendar = Calendar(identifier: .gregorian)
            formatter.timeZone = timeZone
            formatter.dateFormat = "yyyy-MM-dd"
            formatter.isLenient = false
            guard value.range(of: #"\A[0-9]{4}-[0-9]{2}-[0-9]{2}\z"#, options: .regularExpression) != nil,
                  let start = formatter.date(from: value), formatter.string(from: start) == value
            else { return nil }
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = timeZone
            return calendar.date(byAdding: .day, value: 1, to: start)?.addingTimeInterval(-1)
        }
    }

    case create(calendarId: String, marker: UUID, title: String, range: TimeRange, fields: Fields, repeat: Repeat?)
    case update(calendarId: String, target: Target, title: String?, range: TimeRange?, fields: Fields)
    case delete(calendarId: String, target: Target)

    /// A new series is saved whole; changes and deletes only ever touch the one occurrence.
    var span: EKSpan {
        if case .create(_, _, _, _, _, .some) = self { return .futureEvents }
        return .thisEvent
    }

    private enum Kind: String, Decodable { case create, update, delete }
    private enum CodingKeys: String, CodingKey { case kind, calendarId, marker, title, range, target, fields, `repeat` }

    init(from decoder: Decoder) throws {
        let input = try decoder.container(keyedBy: CodingKeys.self)
        let calendarId = try input.decode(String.self, forKey: .calendarId)
        guard !calendarId.isEmpty, calendarId.count <= 256 else { throw CalendarError.invalidRequest }
        let title = try input.decodeIfPresent(String.self, forKey: .title)
        if let title {
            guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  title.count <= 500 else { throw CalendarError.invalidRequest }
        }
        let fields = try input.decodeIfPresent(Fields.self, forKey: .fields) ?? Fields()
        switch try input.decode(Kind.self, forKey: .kind) {
        case .create:
            guard let title else { throw CalendarError.invalidRequest }
            self = .create(
                calendarId: calendarId, marker: try input.decode(UUID.self, forKey: .marker),
                title: title, range: try input.decode(TimeRange.self, forKey: .range), fields: fields,
                repeat: try input.decodeIfPresent(Repeat.self, forKey: .repeat)
            )
        case .update:
            let range = try input.decodeIfPresent(TimeRange.self, forKey: .range)
            guard title != nil || range != nil || !fields.isEmpty else { throw CalendarError.invalidRequest }
            self = .update(
                calendarId: calendarId, target: try input.decode(Target.self, forKey: .target),
                title: title, range: range, fields: fields
            )
        case .delete:
            self = .delete(calendarId: calendarId, target: try input.decode(Target.self, forKey: .target))
        }
    }
}

private extension CalendarMutation.Repeat.Weekday {
    /// EKWeekday's raw value: Sunday is 1.
    var number: Int { Self.allCases.firstIndex(of: self)! + 1 }
}
