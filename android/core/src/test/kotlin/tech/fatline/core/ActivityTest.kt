package tech.fatline.core

import org.json.JSONArray
import org.json.JSONObject
import kotlin.test.*

class ActivityTest {
    private val key = "0x" + "ab".repeat(32)
    private val browser = json("key" to key, "added" to 22, "ended" to JSONObject.NULL, "label" to "Chrome on Mac")
    private fun join(id: Long, time: Long) = json("username" to "person$id", "fid" to id, "time" to time)
    private val post = Post(Ref(3, "0x" + "ab".repeat(20)), "Reply", 22, null, emptyList(),
        emptyList(), false, null, 0, false, 0, false, 0, false)

    @Test fun mixedOrderAndReadBoundary() {
        val page = activityPage(json(
            "items" to JSONArray().put(json("kind" to "reply", "post" to JSONObject())),
            "browsers" to JSONArray().put(browser),
            "joins" to JSONArray().put(join(4, 22)).put(join(5, 21)).put(join(6, 20)),
            "seen" to 20,
        ), 1, "", true) { post }
        val rows = page.activityRows()
        assertEquals("Replied to you", (rows[0] as Entry).label)
        assertEquals("Chrome on Mac", (rows[1] as BrowserSignIn).name)
        assertEquals(listOf(4L, 5L), (rows[2] as Joined).people.map { it.fid })
        assertEquals(20L, rows[3].at)
    }

    @Test fun malformedAndUnrequestedRowsStayOut() {
        val response = json(
            "items" to JSONArray().put("bad").put(json("kind" to "admin", "post" to JSONObject())),
            "joins" to JSONArray().put(join(1, 20)).put(join(-2, 20)).put(join(4, 0)).put(join(5, 25)),
            "browsers" to JSONArray().put(browser).put(json("key" to "not a key")),
            "reports" to JSONArray().put(join(8, 23)),
        )
        for ((first, own) in listOf(true to key, false to "")) {
            val page = activityPage(response, 1, own, first) { error("Unexpected post") }
            assertEquals(listOf(Join(5, "person5", 25)), page.events)
        }
        browser.put("label", "Tap to confirm your password").put("ended", 27)
        val event = activityPage(response, 1, "", true) { null }.events.filterIsInstance<BrowserSignIn>().single()
        assertEquals("A browser", event.name)
        assertEquals(27L, event.ended)
    }
}
