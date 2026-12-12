package samples

import kotlin.test.Ignore
import kotlin.test.Test
import kotlin.test.assertEquals
import org.junit.jupiter.api.Nested
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.CsvSource

class CalculatorTest {
    @Test
    fun adds() {
        println("adding 2 and 2")
        assertEquals(4, 2 + 2)
    }

    @Test
    fun `fails with a readable name`() = assertEquals(5, 2 + 2)

    @Ignore
    @Test
    fun skipped() {
    }

    @ParameterizedTest
    @CsvSource("1, 2, 3", "2, 2, 5")
    fun addsMany(a: Int, b: Int, sum: Int) {
        assertEquals(sum, a + b)
    }

    @Test
    fun readsEnvironment() {
        assertEquals("on", System.getenv("TESTELLIGENT_SAMPLE"))
    }

    @Nested
    inner class WhenNested {
        @Test
        fun works() {}
    }
}
