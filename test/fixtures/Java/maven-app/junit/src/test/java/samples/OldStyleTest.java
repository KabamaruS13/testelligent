package samples;

import static org.junit.Assert.assertEquals;

import org.junit.Ignore;
import org.junit.Test;

public class OldStyleTest {
    @Test
    public void addsTheOldWay() {
        assertEquals(4, 2 + 2);
    }

    @Ignore("Not ready")
    @Test
    public void skippedTheOldWay() {
    }
}
