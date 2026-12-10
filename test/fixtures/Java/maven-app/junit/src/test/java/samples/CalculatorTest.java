package samples;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Disabled;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.RepeatedTest;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

class CalculatorTest {
    @Test
    void adds() {
        System.out.println("adding 2 and 2");
        assertEquals(4, 2 + 2);
    }

    @Test
    @Tag("slow")
    void fails() {
        assertEquals(5, 2 + 2);
    }

    @Disabled("Not ready")
    @Test
    void skipped() {
    }

    @ParameterizedTest
    @CsvSource({"1, 2, 3", "2, 2, 5"})
    void addsMany(int a, int b, int sum) {
        assertEquals(sum, a + b);
    }

    @RepeatedTest(2)
    void repeats() {
    }

    @Test
    @DisplayName("Has a nice name")
    void named() {
    }

    @Test
    void readsEnvironment() {
        assertEquals("on", System.getenv("TESTELLIGENT_SAMPLE"));
    }

    @Nested
    class WhenNested {
        @Test
        void works() {
            assertTrue(true);
        }
    }

    // @Test void commentedOut() {}
    String text = "@Test void inAString() {}";
}
