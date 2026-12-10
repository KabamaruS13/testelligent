package samples;

import static org.testng.Assert.assertEquals;

import org.testng.annotations.DataProvider;
import org.testng.annotations.Test;

public class ShopTest {
    @Test(groups = "fast")
    public void adds() {
        System.out.println("adding 2 and 2");
        assertEquals(2 + 2, 4);
    }

    @Test(groups = {"slow", "money"})
    public void fails() {
        assertEquals(2 + 2, 5);
    }

    @Test(enabled = false)
    public void skipped() {
    }

    @DataProvider
    public Object[][] rows() {
        return new Object[][] {{1, 2, 3}, {2, 2, 5}};
    }

    @Test(dataProvider = "rows")
    public void addsMany(int a, int b, int sum) {
        assertEquals(a + b, sum);
    }

    @Test
    public void readsEnvironment() {
        assertEquals(System.getenv("TESTELLIGENT_SAMPLE"), "on");
    }
}
