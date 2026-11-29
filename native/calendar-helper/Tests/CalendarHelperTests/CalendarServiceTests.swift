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
        result = try await reply(store, ["command": "write-event", "mutation": create])
        XCTAssertNotNil(result["mutation"])
        XCTAssertEqual(store.mutations, 2)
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
        XCTAssertEqual(result["protocol"] as? Int, 3)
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
                    notes: "Agenda\n" + OwnershipNote.text(marker) + String(repeating: "x", count: 2_100),
                    reminders: [30, -60, 0]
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
        XCTAssertEqual(item["reminders"] as? [Int], [-60, 0, 30])
        XCTAssertEqual(detailed["protocol"] as? Int, 3)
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
            XCTAssertEqual(response["protocol"] as? Int, 3, "\(request)")
        }
    }

    func testSeriesRulesMapToEventKitAndAlwaysEnd() throws {
        let weekly = try repeatRule([
            "frequency": "weekly", "interval": 2, "weekdays": ["wednesday", "monday", "monday"], "count": 6,
        ])
        let rule = try XCTUnwrap(weekly.rule(in: TimeZone(identifier: "Europe/Berlin")!))
        XCTAssertEqual(rule.frequency, .weekly)
        XCTAssertEqual(rule.interval, 2)
        XCTAssertEqual(rule.daysOfTheWeek?.map(\.dayOfTheWeek), [.monday, .wednesday])
        XCTAssertEqual(rule.recurrenceEnd?.occurrenceCount, 6)

        let monthly = try repeatRule(["frequency": "monthly", "until": "2027-03-31"])
        let berlin = TimeZone(identifier: "Europe/Berlin")!
        let until = try XCTUnwrap(monthly.rule(in: berlin)?.recurrenceEnd?.endDate)
        XCTAssertEqual(until, date("2027-03-31T21:59:59Z"))
        XCTAssertEqual(monthly.rule(in: berlin)?.interval, 1)
        XCTAssertNil(monthly.rule(in: berlin)?.daysOfTheWeek)
        XCTAssertEqual(try repeatRule(["frequency": "daily", "count": 2]).rule(in: berlin)?.frequency, .daily)
        XCTAssertEqual(try repeatRule(["frequency": "yearly", "count": 3]).rule(in: berlin)?.frequency, .yearly)

        for invalid: [String: Any] in [
            ["frequency": "weekly"],
            ["frequency": "weekly", "count": 3, "until": "2027-03-31"],
            ["frequency": "monthly", "weekdays": ["monday"], "count": 3],
            ["frequency": "daily", "interval": 0, "count": 3],
            ["frequency": "daily", "interval": 100, "count": 3],
            ["frequency": "daily", "count": 1],
            ["frequency": "daily", "count": 367],
            ["frequency": "daily", "until": "2027-02-30"],
            ["frequency": "daily", "until": "2027-03-31T00:00:00Z"],
            ["frequency": "hourly", "count": 3],
        ] {
            XCTAssertThrowsError(try repeatRule(invalid), "\(invalid)")
        }
    }

    func testOnlyANewSeriesIsSavedAsAWholeAndOccurrencesAreWrittenAlone() throws {
        let target: [String: Any] = ["reference": "ref", "revision": "rev", "start": "2026-03-08T14:00:00Z"]
        let single = try mutation(["kind": "create", "marker": UUID().uuidString, "title": "One", "range": range])
        XCTAssertEqual(single.span, .thisEvent)
        let series = try mutation([
            "kind": "create", "marker": UUID().uuidString, "title": "Many", "range": range,
            "repeat": ["frequency": "weekly", "count": 4],
        ])
        XCTAssertEqual(series.span, .futureEvents)
        for kind in ["update", "delete"] {
            let change = try mutation(["kind": kind, "target": target, "title": "Moved"])
            XCTAssertEqual(change.span, .thisEvent, kind)
        }
        // An update needs something to change; fields alone are enough.
        XCTAssertThrowsError(try mutation(["kind": "update", "target": target]))
        let notesOnly = try mutation(["kind": "update", "target": target, "fields": ["notes": ""]])
        guard case .update(_, _, nil, nil, let fields) = notesOnly else { return XCTFail("\(notesOnly)") }
        XCTAssertEqual(fields.notes, "")
    }

    @MainActor
    func testCreateRejectsAnUntilOutsideTheAllowedDateRangeBeforeCallingStore() async throws {
        let store = FakeStore()
        for until in ["2025-01-01", "2030-01-01"] {
            let response = try await reply(store, [
                "command": "write-event",
                "mutation": [
                    "kind": "create", "calendarId": selected.id, "marker": UUID().uuidString,
                    "title": "Fixture", "range": range,
                    "repeat": ["frequency": "daily", "until": until],
                ],
            ])
            XCTAssertEqual(code(response), "invalidRequest", until)
        }
        XCTAssertEqual(store.mutations, 0)

        // The same local dates the server allows, including the day before a spring-forward start.
        let berlin = try XCTUnwrap(TimeZone(identifier: "Europe/Berlin"))
        let utc = try XCTUnwrap(TimeZone(identifier: "Etc/UTC"))
        for (until, first, zone, allowed) in [
            ("2026-03-08", "2026-03-08T14:00:00Z", utc, true),
            ("2028-03-08", "2026-03-08T14:00:00Z", utc, true),
            ("2028-03-09", "2026-03-08T14:00:00Z", utc, false),
            ("2026-03-07", "2026-03-08T14:00:00Z", utc, false),
            ("2026-03-29", "2026-03-29T22:30:00Z", berlin, false),
            ("2026-03-30", "2026-03-29T22:30:00Z", berlin, true),
        ] {
            let rule = try repeatRule(["frequency": "daily", "until": until])
            XCTAssertEqual(rule.endsInTime(after: date(first), in: zone), allowed, "\(until) after \(first)")
        }
    }

    func testUntilIncludesLateStartsOnTheFinalDay() throws {
        let berlin = try XCTUnwrap(TimeZone(identifier: "Europe/Berlin"))
        let repeatRule = try repeatRule(["frequency": "daily", "until": "2026-10-25"])
        let end = try XCTUnwrap(repeatRule.rule(in: berlin)?.recurrenceEnd?.endDate)
        // EventKit keeps the end in whole seconds, so a start is cut to whole seconds as well.
        let late = try JSONDecoder().decode(CalendarMutation.TimeRange.self, from: JSONSerialization.data(withJSONObject: [
            "start": "2026-10-25T23:59:59.5+01:00", "end": "2026-10-26T00:30:00+01:00",
            "timeZone": "Europe/Berlin", "allDay": false,
        ]))
        XCTAssertGreaterThanOrEqual(end, late.start)
        XCTAssertLessThan(end, date("2026-10-25T23:00:00Z"))
    }

    func testUntilUsesTheEndOfTheLocalDayWhenDSTSkipsMidnight() throws {
        let santiago = try XCTUnwrap(TimeZone(identifier: "America/Santiago"))
        let day = try XCTUnwrap(CalendarMutation.Repeat.lastDay("2026-09-06", in: santiago))
        XCTAssertEqual(day.start, date("2026-09-06T04:00:00Z"))
        XCTAssertEqual(day.end, date("2026-09-07T03:00:00Z"))
    }

    func testRemindersBecomeAlarmsBeforeTheStart() throws {
        let fields = try decodeFields(["reminders": [30, 0, 30, 40_320]])
        XCTAssertEqual(fields.alarms?.map(\.relativeOffset), [0, -1_800, -2_419_200])
        XCTAssertEqual(try decodeFields(["reminders": []]).alarms?.count, 0)
        XCTAssertNil(try decodeFields([:]).alarms)
        for invalid: [String: Any] in [
            ["reminders": [1, 2, 3, 4, 5, 6]], ["reminders": [-5]], ["reminders": [40_321]],
            ["location": String(repeating: "l", count: 501)], ["notes": String(repeating: "n", count: 2_001)],
        ] {
            XCTAssertThrowsError(try decodeFields(invalid), "\(invalid)")
        }
    }

    func testWrittenNotesKeepTheEventsMarkersAndNeverTakeOneFromInput() throws {
        let marker = UUID()
        let forged = UUID()
        let created = try XCTUnwrap(OwnershipNote.notes("  Bring slides\n", markers: [marker]))
        XCTAssertEqual(created, "Bring slides\n\n" + OwnershipNote.text(marker))
        XCTAssertEqual(OwnershipNote.notes("", markers: [marker]), OwnershipNote.text(marker))
        XCTAssertEqual(EventDetails(notes: created).notes, "Bring slides")

        // Updating rewrites the visible text and keeps exactly the markers the event had.
        let rewritten = OwnershipNote.notes(
            "New agenda " + OwnershipNote.text(forged), markers: OwnershipNote.markers(in: created)
        )
        XCTAssertEqual(OwnershipNote.markers(in: rewritten), [marker])
        XCTAssertEqual(OwnershipNote.notes("", markers: OwnershipNote.markers(in: created)), OwnershipNote.text(marker))
        // An event without a marker gets none, and clearing its notes leaves none.
        let unowned = OwnershipNote.notes("Theirs " + OwnershipNote.text(forged), markers: OwnershipNote.markers(in: "Mine"))
        XCTAssertEqual(unowned, "Theirs")
        XCTAssertNil(OwnershipNote.notes("", markers: []))
    }

    func testSanitizingInputDoesNotJoinTextIntoAnOwnershipMarker() throws {
        let existing = UUID()
        let inserted = UUID()
        let input = "T3 Code cal\(OwnershipNote.text(UUID()))endar write: \(inserted.uuidString)"
        XCTAssertEqual(OwnershipNote.markers(in: OwnershipNote.notes(input, markers: [existing])), [existing])
        XCTAssertTrue(OwnershipNote.markers(in: OwnershipNote.notes(input, markers: [])).isEmpty)
    }

    func testOwnershipNeedsTheRequiredMarker() throws {
        let marker = UUID()
        let required = try target(["requiredMarker": marker.uuidString])
        XCTAssertTrue(OwnershipNote.owns(required, notes: OwnershipNote.text(marker)))
        XCTAssertTrue(OwnershipNote.owns(required, notes: "Agenda\n\n" + OwnershipNote.text(marker)))
        XCTAssertFalse(OwnershipNote.owns(required, notes: OwnershipNote.text(UUID())))
        XCTAssertFalse(OwnershipNote.owns(required, notes: nil))
        XCTAssertNil(try target([:]).requiredMarker)
    }

    func testCopiedSeriesNotesDoNotAuthorizeASeparateSeries() throws {
        let marker = UUID()
        let notes = OwnershipNote.notes("Fixture agenda", markers: [marker])
        // The server names the marker only for the reference it saved; a series marker is no key.
        let duplicate = try target([
            "reference": "duplicated-occurrence", "requiredMarker": UUID().uuidString,
            "seriesMarkers": [marker.uuidString],
        ])
        XCTAssertFalse(OwnershipNote.owns(duplicate, notes: notes))
        XCTAssertFalse(OwnershipNote.owns(try target(["seriesMarkers": [marker.uuidString]]), notes: notes))
    }

    private let range: [String: Any] = [
        "start": "2026-03-08T14:00:00Z", "end": "2026-03-08T15:00:00Z", "timeZone": "Etc/UTC", "allDay": false,
    ]

    private func mutation(_ fields: [String: Any]) throws -> CalendarMutation {
        let body = fields.merging(["calendarId": selected.id]) { current, _ in current }
        return try JSONDecoder().decode(CalendarMutation.self, from: JSONSerialization.data(withJSONObject: body))
    }

    private func repeatRule(_ fields: [String: Any]) throws -> CalendarMutation.Repeat {
        try JSONDecoder().decode(CalendarMutation.Repeat.self, from: JSONSerialization.data(withJSONObject: fields))
    }

    private func decodeFields(_ fields: [String: Any]) throws -> CalendarMutation.Fields {
        try JSONDecoder().decode(CalendarMutation.Fields.self, from: JSONSerialization.data(withJSONObject: fields))
    }

    private func target(_ fields: [String: Any]) throws -> CalendarMutation.Target {
        let body = fields.merging(["reference": "ref", "revision": "rev", "start": "2026-03-08T14:00:00Z"]) { c, _ in c }
        return try JSONDecoder().decode(CalendarMutation.Target.self, from: JSONSerialization.data(withJSONObject: body))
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
