package tech.fatline.core

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class GeneratedPictureTest {
    /** The network’s, the web’s and the iPhone’s tests read the same file. */
    @Test fun everyAppDrawsTheSamePicture() {
        val vectors = JSONObject(File("../../network/test/picture-vectors.json").readText()).getJSONArray("vectors")
        assertEquals(true, vectors.length() > 0)
        for (i in 0 until vectors.length()) vectors.getJSONObject(i).let {
            val picture = GeneratedPicture(it.getString("input"))
            val name = it.getString("input")
            assertEquals(name, it.getString("start"), "#%06X".format(picture.start))
            assertEquals(name, it.getString("end"), "#%06X".format(picture.end))
            assertEquals(name, it.getString("letter"), picture.letter)
        }
    }
}
