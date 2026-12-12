package samples;

import static org.junit.Assert.assertEquals;

import java.util.Arrays;
import java.util.Collection;
import org.junit.Ignore;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.junit.runners.Parameterized;

public class OldStyleTest {
    @Test
    public void adds() {
        System.out.println("adding 2 and 2");
        assertEquals(4, 2 + 2);
    }

    @Test
    public void fails() {
        assertEquals(5, 2 + 2);
    }

    @Ignore("Not ready")
    @Test
    public void skipped() {
    }

    @RunWith(Parameterized.class)
    public static class Rows {
        @Parameterized.Parameters
        public static Collection<Object[]> rows() {
            return Arrays.asList(new Object[][] {{1, 2, 3}, {2, 2, 5}});
        }

        private final int a;
        private final int b;
        private final int sum;

        public Rows(int a, int b, int sum) {
            this.a = a;
            this.b = b;
            this.sum = sum;
        }

        @Test
        public void addsMany() {
            assertEquals(sum, a + b);
        }
    }
}
