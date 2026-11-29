import CryptoKit
import Foundation

enum CalendarAuthorization: String, Encodable {
    case notDetermined, restricted, denied, writeOnly, fullAccess, unknown
}

enum CalendarError: String, Error, Encodable {
    case invalidRequest, notAuthorized, unknownCalendar, storeUnavailable, timeout
    case readOnlyCalendar, eventNotFound, eventChanged, unsupportedEvent, eventNotOwned
}

struct CalendarSummary: Encodable {
    let id: String
    let title: String
}

struct CalendarDetails: Encodable {
    let id: String
    let title: String
    let sourceName: String
    let writable: Bool
}

struct EventPerson: Encodable, Equatable {
    let name: String?
    let email: String?
}

struct EventAttendee: Encodable, Equatable {
    let name: String?
    let email: String?
    /// EKParticipantStatus: unknown, pending, accepted, declined, tentative, delegated, completed, inProcess.
    let status: String
}

/// What `details: true` adds to an event, cut to the limits below. Absent fields are empty.
struct EventDetails: Encodable {
    static let maxAttendees = 50
    static let maxNotesCharacters = 2_000

    let location: String?
    let url: String?
    let organizer: EventPerson?
    let attendees: [EventAttendee]?
    let attendeesTruncated: Bool?
    let notes: String?
    let notesTruncated: Bool?
    /// Minutes before the start of each relative alarm; negative is after the start.
    let reminders: [Int]?

    init(
        location: String? = nil, url: URL? = nil, organizer: EventPerson? = nil,
        attendees: [EventAttendee] = [], notes: String? = nil, reminders: [Int] = []
    ) {
        self.reminders = reminders.isEmpty ? nil : reminders.sorted()
        self.location = location.flatMap { $0.isEmpty ? nil : $0 }
        self.url = url?.absoluteString
        self.organizer = organizer
        self.attendees = attendees.isEmpty ? nil : Array(attendees.prefix(Self.maxAttendees))
        attendeesTruncated = attendees.count > Self.maxAttendees ? true : nil
        let visible = notes.map(OwnershipNote.removing)?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.notes = visible.flatMap { $0.isEmpty ? nil : String($0.prefix(Self.maxNotesCharacters)) }
        notesTruncated = (visible?.count ?? 0) > Self.maxNotesCharacters ? true : nil
    }
}

/// The line that marks an event this helper created for a Bot, after any notes the Bot wrote.
/// An event is owned when its notes contain the marker; reads never return it, and written notes
/// keep the markers the event had and never take one from the input.
enum OwnershipNote {
    private static let pattern =
        #"T3 Code calendar write: ([0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})"#

    static func text(_ marker: UUID) -> String {
        "T3 Code calendar write: \(marker.uuidString)"
    }

    /// Until none is left: one pass can join the text around a removed marker into a new one.
    static func removing(from notes: String) -> String {
        var text = notes
        while true {
            let next = text.replacingOccurrences(of: pattern, with: "", options: .regularExpression)
            if next == text { return text }
            text = next
        }
    }

    static func markers(in notes: String?) -> [UUID] {
        guard let notes, let expression = try? NSRegularExpression(pattern: pattern) else { return [] }
        return expression.matches(in: notes, range: NSRange(notes.startIndex..., in: notes)).compactMap { match in
            Range(match.range(at: 1), in: notes).flatMap { UUID(uuidString: String(notes[$0])) }
        }
    }

    static func owns(_ target: CalendarMutation.Target, notes: String?) -> Bool {
        guard let required = target.requiredMarker else { return false }
        return markers(in: notes).contains(required)
    }

    /// The notes to store: the visible text, then one line per marker. Nil when both are empty.
    static func notes(_ visible: String, markers: [UUID]) -> String? {
        let text = removing(from: visible).trimmingCharacters(in: .whitespacesAndNewlines)
        let lines = markers.map(Self.text).joined(separator: "\n")
        let joined = [text, lines].filter { !$0.isEmpty }.joined(separator: "\n\n")
        return joined.isEmpty ? nil : joined
    }
}

struct CalendarEvent: Encodable {
    let title: String
    let calendar: CalendarSummary
    let start: Date
    let end: Date
    let allDay: Bool
    let reference: String
    let revision: String
    let timeZone: TimeZone
    /// Set by the store when the query asks for details; read only for the events returned.
    var loadDetails: (() -> EventDetails)?
    var details: EventDetails?

    init(
        title: String, calendar: CalendarSummary, start: Date, end: Date, allDay: Bool,
        itemID: String, occurrenceDate: Date?, timeZone: TimeZone, lastModifiedAt: Date? = nil
    ) {
        self.title = title
        self.calendar = calendar
        self.start = start
        self.allDay = allDay
        self.timeZone = timeZone
        var hostCalendar = Calendar(identifier: .gregorian)
        hostCalendar.timeZone = timeZone
        if allDay, let day = hostCalendar.dateInterval(of: .day, for: end), end != day.start {
            self.end = day.end
        } else {
            self.end = end
        }
        let occurrence = occurrenceDate.map { String($0.timeIntervalSinceReferenceDate) } ?? ""
        let identity = "\(calendar.id.utf8.count):\(calendar.id)\(itemID.utf8.count):\(itemID)\(occurrence)"
        self.reference = Data(SHA256.hash(data: Data(identity.utf8))).base64EncodedString()
        let revisionInput = [
            identity, title, String(start.timeIntervalSinceReferenceDate),
            String(self.end.timeIntervalSinceReferenceDate), String(allDay),
            String(describing: lastModifiedAt?.timeIntervalSinceReferenceDate)
        ].map { "\($0.utf8.count):\($0)" }.joined()
        self.revision = Data(SHA256.hash(data: Data(revisionInput.utf8))).base64EncodedString()
    }

    private enum CodingKeys: String, CodingKey {
        case title, calendar, start, end, allDay, reference, revision, timeZone
    }

    func encode(to encoder: Encoder) throws {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = timeZone
        formatter.dateFormat = allDay ? "yyyy-MM-dd" : "yyyy-MM-dd'T'HH:mm:ssxxx"
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(title, forKey: .title)
        try container.encode(calendar, forKey: .calendar)
        try container.encode(formatter.string(from: start), forKey: .start)
        try container.encode(formatter.string(from: end), forKey: .end)
        try container.encode(allDay, forKey: .allDay)
        try container.encode(reference, forKey: .reference)
        try container.encode(revision, forKey: .revision)
        try container.encode(timeZone.identifier, forKey: .timeZone)
        try details?.encode(to: encoder)
    }
}

struct EventQuery {
    let start: Date
    let end: Date
    let calendarIDs: Set<String>
    let limit: Int
    let details: Bool

    init(start: String?, end: String?, calendarIDs: [String]?, limit: Int?, details: Bool? = nil) throws {
        let limit = limit ?? 50
        guard let start, let end,
              let first = Self.parseBound(start), let last = Self.parseBound(end),
              first < last, last.timeIntervalSince(first) <= 92 * 24 * 60 * 60,
              let calendarIDs, !calendarIDs.isEmpty, calendarIDs.allSatisfy({ !$0.isEmpty }),
              (1...250).contains(limit) else {
            throw CalendarError.invalidRequest
        }
        self.start = first
        self.end = last
        self.calendarIDs = Set(calendarIDs)
        self.limit = limit
        self.details = details ?? false
    }

    func contains(_ event: CalendarEvent) -> Bool {
        calendarIDs.contains(event.calendar.id) && event.start < end
            && event.end >= event.start && (event.start >= start || event.end > start)
    }

    static func parseBound(_ value: String) -> Date? {
        let timestamp = value.uppercased()
        let pattern = #"\A[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]+)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])\z"#
        guard timestamp.range(of: pattern, options: .regularExpression) != nil else { return nil }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ssXXXXX"
        formatter.isLenient = false
        guard let fraction = timestamp.range(of: #"\.[0-9]+"#, options: .regularExpression) else {
            return formatter.date(from: timestamp)
        }
        let wholeSeconds = timestamp.replacingCharacters(in: fraction, with: "")
        guard let date = formatter.date(from: wholeSeconds),
              let seconds = Double("0" + timestamp[fraction]) else { return nil }
        return date.addingTimeInterval(seconds)
    }
}

@MainActor
protocol CalendarStore {
    var authorization: CalendarAuthorization { get }
    func requestFullAccess() async throws
    func calendars() throws -> [CalendarDetails]
    func events(in query: EventQuery) throws -> [CalendarEvent]
    func mutate(_ mutation: CalendarMutation) throws -> CalendarEvent?
}

enum CalendarResponse: Encodable {
    case status(authorization: CalendarAuthorization)
    case calendars(items: [CalendarDetails])
    case events(items: [CalendarEvent], truncated: Bool?)
    case mutation(event: CalendarEvent?)
    case error(code: CalendarError)

    /// Stated in every response so the server can tell this helper from older ones, which ignore
    /// or refuse what they predate: 2 added `details`, 92-day ranges and limits above 100; 3 added
    /// `write-event` with `fields` and `repeat`, reminders in details and occurrence writes.
    static let protocolVersion = 3

    func json() throws -> Data {
        try JSONEncoder().encode(Versioned(response: self))
    }

    private struct Versioned: Encodable {
        let response: CalendarResponse

        private enum CodingKeys: String, CodingKey { case `protocol` }

        func encode(to encoder: Encoder) throws {
            try response.encode(to: encoder)
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(CalendarResponse.protocolVersion, forKey: .protocol)
        }
    }
}

enum CalendarRequest: Decodable {
    case status, setup, listCalendars
    case listEvents(EventQuery)
    case mutateEvent(CalendarMutation)

    private struct Payload: Decodable {
        enum Command: String, Decodable {
            case status, setup
            case listCalendars = "list-calendars"
            case listEvents = "list-events"
            case mutateEvent = "mutate-event"
            /// The same mutation under a name older helpers refuse, for what they would ignore.
            case writeEvent = "write-event"
        }

        let command: Command
        let start: String?
        let end: String?
        let calendarIds: [String]?
        let limit: Int?
        let details: Bool?
        let mutation: CalendarMutation?
    }

    init(from decoder: Decoder) throws {
        let payload = try Payload(from: decoder)
        switch payload.command {
        case .status: self = .status
        case .setup: self = .setup
        case .listCalendars: self = .listCalendars
        case .mutateEvent, .writeEvent:
            guard let mutation = payload.mutation else { throw CalendarError.invalidRequest }
            self = .mutateEvent(mutation)
        case .listEvents:
            self = .listEvents(try EventQuery(
                start: payload.start, end: payload.end, calendarIDs: payload.calendarIds,
                limit: payload.limit, details: payload.details
            ))
        }
    }

    var timeout: DispatchTimeInterval {
        if case .setup = self { return .seconds(180) }
        return .seconds(30)
    }
}

@MainActor
struct CalendarService {
    let store: any CalendarStore

    func respond(to request: CalendarRequest?) async -> CalendarResponse {
        guard let request else { return .error(code: .invalidRequest) }
        do {
            switch request {
            case .status:
                return .status(authorization: store.authorization)
            case .setup:
                if store.authorization == .notDetermined || store.authorization == .writeOnly {
                    try await store.requestFullAccess()
                }
                return .status(authorization: store.authorization)
            case .listCalendars:
                guard store.authorization == .fullAccess else { return .error(code: .notAuthorized) }
                return .calendars(items: try store.calendars())
            case .mutateEvent(let mutation):
                guard store.authorization == .fullAccess else { return .error(code: .notAuthorized) }
                return .mutation(event: try store.mutate(mutation))
            case .listEvents(let query):
                guard store.authorization == .fullAccess else { return .error(code: .notAuthorized) }
                let available = Set(try store.calendars().map(\.id))
                guard query.calendarIDs.isSubset(of: available) else { return .error(code: .unknownCalendar) }
                let events = try store.events(in: query).filter(query.contains).sorted {
                    ($0.start, $0.reference) < ($1.start, $1.reference)
                }
                let shown = events.prefix(query.limit).map { event in
                    guard query.details else { return event }
                    var detailed = event
                    detailed.details = event.loadDetails?() ?? EventDetails()
                    return detailed
                }
                return .events(items: shown, truncated: events.count > query.limit ? true : nil)
            }
        } catch let error as CalendarError {
            return .error(code: error)
        } catch {
            return .error(code: .storeUnavailable)
        }
    }
}
