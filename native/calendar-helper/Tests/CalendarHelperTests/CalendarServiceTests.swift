import Foundation
import XCTest
@testable import CalendarHelper

private let selected = CalendarDetails(id: "selected", title: "Work", sourceName: "Fixture", writable: true)
private let other = CalendarDetails(id: "other", title: "Personal", sourceName: "Fixture", writable: false)

@MainActor
private final class FakeStore: CalendarStore {
    enum Failure: Error { case offline }

    var authorization: CalendarAuthorization = .fullAccess
    var fails = false
    var promptCount = 0
    var reads = 0
    var eventReads = 0
    var mutations = 0
    var selectedIDs: [String] = []
    var occurrences: [CalendarEvent] = []

    func requestFullAccess() async throws {
        promptCount += 1
        if fails { throw Failure.offline }
        authorization = .fullAccess
    }

    func calendars() throws -> [CalendarDetails] {
        reads += 1
        if fails { throw Failure.offline }
        return [selected, other]
    }

    func events(in query: EventQuery) throws -> [CalendarEvent] {
        reads += 1
        eventReads += 1
        if fails { throw Failure.offline }
        selectedIDs = query.calendarIDs.sorted()
        return occurrences
    }

    func mutate(_ mutation: CalendarMutation) throws -> CalendarEvent? {
        mutations += 1
        if fails { throw Failure.offline }
        return occurrences.first
    }
}

final class CalendarServiceTests: XCTestCase {
    @MainActor
    func testRejectsInvalidBoundsLimitsAndMissingSelectionsBeforeReading() async throws {
        let store = FakeStore()
        let cases: [[String: Any]] = [
            ["start": "2026-02-30T00:00:00Z"],
            ["start": "2026-03-08T00:00:00"],
            ["start": "2026-03-08T00:00:00+24:00"],
            ["start": "2026-03-08T00:00:00Zjunk"],
            ["start": "2026-03-08"],
            ["end": "2026-03-08T00:00:00Z"],
            ["end": "2026-03-07T23:59:59Z"],
            ["end": "2026-06-08T00:00:00.001Z"],
            ["calendarIds": NSNull()],
            ["calendarIds": []],
            ["calendarIds": [""]],
            ["limit": 0],
            ["limit": 251],
            ["details": "yes"],
            ["limit": 2.5],
        ]
        for state in [CalendarAuthorization.fullAccess, .notDetermined] {
            store.authorization = state
            for fields in cases {
                let result = try await reply(store, eventsRequest(fields))
                XCTAssertEqual(code(result), "invalidRequest", "\(state): \(fields)")
            }
        }
        XCTAssertEqual(store.reads, 0)
    }

    @MainActor
    func testMutationNeedsFullAccessAndValidBoundsBeforeCallingStore() async throws {
        let store = FakeStore()
        let range: [String: Any] = [
            "start": "2026-03-08T14:00:00Z", "end": "2026-03-08T15:00:00Z",
            "timeZone": "Etc/UTC", "allDay": false
        ]
        let create: [String: Any] = [
            "kind": "create", "calendarId": selected.id, "title": "Fixture",
            "marker": UUID().uuidString, "range": range
        ]
        store.authorization = .denied
        var result = try await reply(store, ["command": "mutate-event", "mutation": create])
        XCTAssertEqual(code(result), "notAuthorized")
        XCTAssertEqual(store.mutations, 0)
        XCTAssertEqual(store.promptCount, 0)

        store.authorization = .fullAccess
        var invalid = create
        invalid["range"] = range.merging(["allDay": true]) { _, replacement in replacement }
        result = try await reply(store, ["command": "mutate-event", "mutation": invalid])
        XCTAssertEqual(code(result), "invalidRequest")
        XCTAssertEqual(store.mutations, 0)

        result = try await reply(store, ["command": "mutate-event", "mutation": create])
        XCTAssertNotNil(result["mutation"])
        XCTAssertEqual(store.mutations, 1)
    }

    @MainActor
    func testLimitsAndOrdersResults() async throws {
        let store = FakeStore()
        let start = date("2026-03-08T00:00:00Z")
        store.occurrences = (0..<300).reversed().map { minute in
            let time = start.addingTimeInterval(Double(minute * 60))
            return event("Event \(minute)", time, time.addingTimeInterval(60))
        }
        for (fields, count) in [([:], 50), (["limit": 250], 250), (["limit": 1], 1)] {
            let result = try await reply(store, eventsRequest(fields))
            let items = try items(result, "events")
            XCTAssertEqual(items.count, count)
            XCTAssertEqual(items.last?["title"] as? String, "Event \(count - 1)")
            XCTAssertEqual((result["events"] as? [String: Any])?["truncated"] as? Bool, true)
        }
        store.occurrences = Array(store.occurrences.prefix(50))
        let complete = try await reply(store, eventsRequest())
        XCTAssertEqual(try items(complete, "events").count, 50)
        XCTAssertNil((complete["events"] as? [String: Any])?["truncated"])
    }

    @MainActor
    func testCalendarSelectionRejectsMissingIDsAndFiltersUnselectedEvents() async throws {
        let store = FakeStore()
        let start = date("2026-03-08T08:00:00Z")
        let end = date("2026-03-08T09:00:00Z")
        store.occurrences = [event("Allowed", start, end), event("Unselected", start, end, calendar: other)]
        let missing = try await reply(store, eventsRequest(["calendarIds": [selected.id, "retired"]]))
        XCTAssertEqual(code(missing), "unknownCalendar")
        XCTAssertEqual(store.eventReads, 0)
        let result = try await reply(store, eventsRequest(["calendarIds": [selected.id, selected.id]]))
        XCTAssertEqual(store.selectedIDs, [selected.id])
        XCTAssertEqual(try items(result, "events").compactMap { $0["title"] as? String }, ["Allowed"])

        let calendars = try await reply(store, ["command": "list-calendars"])
        XCTAssertEqual(
            try items(calendars, "calendars") as NSArray,
            [
                ["id": "selected", "title": "Work", "sourceName": "Fixture", "writable": true],
                ["id": "other", "title": "Personal", "sourceName": "Fixture", "writable": false],
            ] as NSArray
        )
    }

    @MainActor
    func testRecurringOccurrencesAndAllDayEventAcrossDST() async throws {
        let store = FakeStore()
        let beforeDST = date("2026-03-07T17:00:00Z")
        let recurringStart = date("2026-03-08T09:30:00Z")
        let allDayStart = date("2026-03-08T08:00:00Z")
        let allDayEnd = date("2026-03-09T06:59:59Z")
        let midnight = date("2026-03-09T07:00:00Z")
        let nextDay = date("2026-03-10T07:00:00Z")
        store.occurrences = [
            event("Outside", beforeDST, beforeDST.addingTimeInterval(3600), occurrenceDate: beforeDST),
            event(
                "Recurring", recurringStart, recurringStart.addingTimeInterval(3600), occurrenceDate: recurringStart
            ),
            event("Moved", midnight, midnight.addingTimeInterval(3600), occurrenceDate: nextDay),
            event("All day", allDayStart, allDayEnd, allDay: true),
            event("Starts at end", nextDay, nextDay.addingTimeInterval(3600)),
            event("Ends at start", beforeDST, allDayStart),
        ]
        let result = try await reply(store, eventsRequest([
            "start": "2026-03-08T00:00:00-08:00",
            "end": "2026-03-10T00:00:00-07:00",
        ]))
        let items = try items(result, "events")
        XCTAssertEqual(items.compactMap { $0["title"] as? String }, ["All day", "Recurring", "Moved"])
        let allDay = try XCTUnwrap(items.first)
        XCTAssertEqual(allDay["allDay"] as? Bool, true)
        XCTAssertEqual(allDay["start"] as? String, "2026-03-08")
        XCTAssertEqual(allDay["end"] as? String, "2026-03-09")
        let recurring = try XCTUnwrap(items.dropFirst().first)
        XCTAssertEqual(recurring["start"] as? String, "2026-03-08T01:30:00-08:00")
        XCTAssertEqual(recurring["end"] as? String, "2026-03-08T03:30:00-07:00")
        XCTAssertEqual(recurring["timeZone"] as? String, "America/Los_Angeles")
        XCTAssertEqual(Set(items.compactMap { $0["reference"] as? String }).count, 3)
    }

    @MainActor
    func testExactlyNinetyTwoElapsedDaysWithOffsetsAndFractions() async throws {
        let store = FakeStore()
        let result = try await reply(store, eventsRequest([
            "start": "2026-03-07t23:00:00.125-08:00",
            "end": "2026-06-08T00:00:00.125-07:00",
        ]))
        XCTAssertTrue(try items(result, "events").isEmpty)
    }

    @MainActor
    func testEventJSONOnlyExposesAllowedFieldsAndAnOpaqueReference() async throws {
        let store = FakeStore()
        let start = date("2026-03-08T08:00:00Z")
        store.occurrences = [event("Fixture", start, start.addingTimeInterval(3600))]
        let result = try await reply(store, eventsRequest())
        let item = try XCTUnwrap(try items(result, "events").first)
        XCTAssertEqual(Set(item.keys), ["title", "calendar", "start", "end", "allDay", "timeZone", "reference", "revision"])
        XCTAssertEqual(item["calendar"] as? [String: String], ["id": selected.id, "title": selected.title])
        let reference = try XCTUnwrap(item["reference"] as? String)
        XCTAssertEqual(Data(base64Encoded: reference)?.count, 32)
        XCTAssertFalse(reference.contains("private-item-id"))
        XCTAssertEqual(result["protocol"] as? Int, 2)
    }

    @MainActor
    func testDetailsAreOptInCappedAndHideTheOwnershipMarker() async throws {
        let store = FakeStore()
        let start = date("2026-03-08T08:00:00Z")
        var loads = 0
        let marker = UUID()
        let guests = (0..<60).map { EventAttendee(name: "Guest \($0)", email: nil, status: "accepted") }
        store.occurrences = (0..<3).map { index in
            var item = event("Event \(index)", start.addingTimeInterval(Double(index * 60)), start.addingTimeInterval(3600))
            item.loadDetails = {
                loads += 1
                return EventDetails(
                    location: "Room 4", url: URL(string: "https://example.com/call"),
                    organizer: EventPerson(name: "Ana", email: "ana@example.com"), attendees: guests,
                    notes: "Agenda\n" + OwnershipNote.text(marker) + String(repeating: "x", count: 2_100)
                )
            }
            return item
        }

        let plain = try await reply(store, eventsRequest(["limit": 2]))
        XCTAssertEqual(
            Set(try XCTUnwrap(try items(plain, "events").first).keys),
            ["title", "calendar", "start", "end", "allDay", "timeZone", "reference", "revision"]
        )
        XCTAssertEqual(loads, 0)

        let detailed = try await reply(store, eventsRequest(["limit": 2, "details": true]))
        XCTAssertEqual(loads, 2)
        let item = try XCTUnwrap(try items(detailed, "events").first)
        XCTAssertEqual(item["location"] as? String, "Room 4")
        XCTAssertEqual(item["url"] as? String, "https://example.com/call")
        XCTAssertEqual(item["organizer"] as? [String: String], ["name": "Ana", "email": "ana@example.com"])
        let attendees = try XCTUnwrap(item["attendees"] as? [[String: String]])
        XCTAssertEqual(attendees.count, 50)
        XCTAssertEqual(attendees.first, ["name": "Guest 0", "status": "accepted"])
        XCTAssertEqual(item["attendeesTruncated"] as? Bool, true)
        let notes = try XCTUnwrap(item["notes"] as? String)
        XCTAssertEqual(notes.count, 2_000)
        XCTAssertTrue(notes.hasPrefix("Agenda\nxxx"))
        XCTAssertFalse(notes.contains("T3 Code calendar write"))
        XCTAssertEqual(item["notesTruncated"] as? Bool, true)
        XCTAssertEqual(detailed["protocol"] as? Int, 2)
    }

    @MainActor
    func testDetailsOmitEmptyFieldsAndANoteThatIsOnlyTheMarker() async throws {
        let only = EventDetails(notes: " \(OwnershipNote.text(UUID()))\n")
        let data = try JSONEncoder().encode(only)
        XCTAssertEqual(try JSONSerialization.jsonObject(with: data) as? [String: Int], [:])
        let short = EventDetails(location: "", attendees: [EventAttendee(name: nil, email: "b@example.com", status: "pending")], notes: "Bring slides")
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(short)) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["attendees", "notes"])
        XCTAssertEqual(object["notes"] as? String, "Bring slides")
    }

    @MainActor
    func testEveryResponseStatesTheProtocol() async throws {
        let store = FakeStore()
        for request in [["command": "status"], ["command": "list-calendars"], eventsRequest(["limit": 0])] {
            let response = try await reply(store, request)
            XCTAssertEqual(response["protocol"] as? Int, 2, "\(request)")
        }
    }

    @MainActor
    func testStatusAndReadsNeverPromptAndOnlyExplicitSetupRequestsAccess() async throws {
        let store = FakeStore()
        for state in [CalendarAuthorization.notDetermined, .denied, .restricted, .writeOnly, .unknown] {
            store.authorization = state
            let status = try await reply(store, ["command": "status"])
            XCTAssertEqual((status["status"] as? [String: String])?["authorization"], state.rawValue)
            let events = try await reply(store, eventsRequest())
            XCTAssertEqual(code(events), "notAuthorized")
            let calendars = try await reply(store, ["command": "list-calendars"])
            XCTAssertEqual(code(calendars), "notAuthorized")
        }
        XCTAssertEqual(store.promptCount, 0)
        XCTAssertEqual(store.reads, 0)

        store.authorization = .notDetermined
        let setup = try await reply(store, ["command": "setup"])
        XCTAssertEqual((setup["status"] as? [String: String])?["authorization"], "fullAccess")
        XCTAssertEqual(store.promptCount, 1)
    }

    @MainActor
    func testStoreFailureReturnsTypedError() async throws {
        let store = FakeStore()
        store.fails = true
        let events = try await reply(store, eventsRequest())
        XCTAssertEqual(code(events), "storeUnavailable")
        let calendars = try await reply(store, ["command": "list-calendars"])
        XCTAssertEqual(code(calendars), "storeUnavailable")
        store.authorization = .notDetermined
        let setup = try await reply(store, ["command": "setup"])
        XCTAssertEqual(code(setup), "storeUnavailable")
    }

    private func date(_ timestamp: String) -> Date {
        ISO8601DateFormatter().date(from: timestamp)!
    }

    private func event(
        _ title: String, _ start: Date, _ end: Date, calendar: CalendarDetails = selected,
        allDay: Bool = false, occurrenceDate: Date? = nil
    ) -> CalendarEvent {
        CalendarEvent(
            title: title, calendar: CalendarSummary(id: calendar.id, title: calendar.title),
            start: start, end: end, allDay: allDay, itemID: "private-item-id",
            occurrenceDate: occurrenceDate, timeZone: TimeZone(identifier: "America/Los_Angeles")!
        )
    }

    private func eventsRequest(_ overrides: [String: Any] = [:]) -> [String: Any] {
        [
            "command": "list-events",
            "start": "2026-03-08T00:00:00Z",
            "end": "2026-03-22T00:00:00Z",
            "calendarIds": [selected.id],
        ].merging(overrides) { _, override in override }
    }

    @MainActor
    private func reply(_ store: FakeStore, _ request: [String: Any]) async throws -> [String: Any] {
        let data = try JSONSerialization.data(withJSONObject: request)
        let command = try? JSONDecoder().decode(CalendarRequest.self, from: data)
        let result = await CalendarService(store: store).respond(to: command)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: result.json()) as? [String: Any])
    }

    private func code(_ response: [String: Any]) -> String? {
        (response["error"] as? [String: String])?["code"]
    }

    private func items(_ response: [String: Any], _ key: String) throws -> [[String: Any]] {
        try XCTUnwrap((response[key] as? [String: Any])?["items"] as? [[String: Any]])
    }
}
