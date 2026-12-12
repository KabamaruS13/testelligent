package testelligent;

import org.junit.platform.engine.FilterResult;
import org.junit.platform.engine.TestDescriptor;
import org.junit.platform.launcher.PostDiscoveryFilter;

/**
 * Choosing scenarios with cucumber.features makes the Cucumber engine run them by itself as well as inside the project's suite.
 * This keeps only the suite, which has the project's settings.
 */
public final class SuiteFilter implements PostDiscoveryFilter {
    private static final boolean SUITE_ONLY = "suite".equals(System.getenv("TESTELLIGENT_CUCUMBER"));

    @Override
    public FilterResult apply(TestDescriptor test) {
        return FilterResult.includedIf(!SUITE_ONLY || !test.getUniqueId().toString().startsWith("[engine:cucumber]"));
    }
}
