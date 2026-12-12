package testelligent;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import org.junit.platform.engine.TestExecutionResult;
import org.junit.platform.engine.TestSource;
import org.junit.platform.engine.support.descriptor.ClassSource;
import org.junit.platform.engine.support.descriptor.MethodSource;
import org.junit.platform.launcher.TestExecutionListener;
import org.junit.platform.launcher.TestIdentifier;
import org.junit.platform.launcher.TestPlan;

/** Reports everything that runs on the JUnit Platform: JUnit 5 and later, JUnit 4 through Vintage, and Kotest. */
public final class JUnitListener implements TestExecutionListener {
    private final Map<String, Long> started = new ConcurrentHashMap<>();
    private final Map<String, Report.Capture> captures = new ConcurrentHashMap<>();
    private volatile TestPlan plan;

    @Override
    public void testPlanExecutionStarted(TestPlan testPlan) {
        plan = testPlan;
    }

    @Override
    public void executionStarted(TestIdentifier id) {
        if (id.isTest() && wanted(id)) {
            started.put(id.getUniqueId(), System.nanoTime());
            captures.put(id.getUniqueId(), Report.Capture.start());
        }
    }

    @Override
    public void executionSkipped(TestIdentifier id, String reason) {
        if (!wanted(id)) {
            return;
        }
        // A skipped class or parameterized method skips what is in it.
        boolean any = false;
        for (TestIdentifier inside : plan.getDescendants(id)) {
            if (inside.isTest()) {
                report(inside, "skipped", reason, null);
                any = true;
            }
        }
        if (!any) {
            report(id, "skipped", reason, null);
        }
    }

    @Override
    public void executionFinished(TestIdentifier id, TestExecutionResult result) {
        if (!wanted(id)) {
            return;
        }
        Throwable error = result.getThrowable().orElse(null);
        boolean failed = result.getStatus() == TestExecutionResult.Status.FAILED;
        if (id.isTest()) {
            boolean aborted = result.getStatus() == TestExecutionResult.Status.ABORTED;
            report(id, failed ? "failed" : aborted ? "skipped" : "passed", aborted && error != null ? error.getMessage() : null, failed ? error : null);
        } else if (failed && plan.getChildren(id).stream().noneMatch(TestIdentifier::isContainer)) {
            // Something around the tests broke, such as @BeforeAll: they will not report for themselves.
            Map<String, Object> e = describe(id);
            e.put("around", true);
            e.put("outcome", "failed");
            Report.failure(e, error);
            Report.emit(e);
        }
    }

    /** CucumberPlugin reports scenarios, with their steps. */
    private static boolean wanted(TestIdentifier id) {
        return Report.ACTIVE && !id.getUniqueId().contains("[engine:cucumber]");
    }

    private void report(TestIdentifier id, String outcome, String reason, Throwable error) {
        Map<String, Object> e = describe(id);
        e.put("outcome", outcome);
        Long from = started.remove(id.getUniqueId());
        e.put("ms", from == null ? 0 : (System.nanoTime() - from) / 1e6);
        e.put("message", reason);
        Report.failure(e, error);
        Report.Capture capture = captures.remove(id.getUniqueId());
        if (capture != null) {
            capture.stop(e);
        }
        Report.emit(e);
    }

    /** The class and method behind an identifier, and the display names on the way from there to it. */
    private Map<String, Object> describe(TestIdentifier id) {
        Map<String, Object> e = Report.event();
        e.put("engine", id.getUniqueId().replaceAll("^.*\\[engine:([^\\]]*)\\].*$", "$1"));
        List<TestIdentifier> chain = new ArrayList<>();
        for (Optional<TestIdentifier> at = Optional.of(id); at.isPresent(); at = plan.getParent(at.get())) {
            chain.add(at.get());
        }
        // The outermost method: what is inside it are its invocations or dynamic tests.
        int owner = -1;
        for (int i = 0; i < chain.size(); i++) {
            if (source(chain.get(i)) instanceof MethodSource) {
                owner = i;
            }
        }
        if (owner >= 0) {
            MethodSource method = (MethodSource) source(chain.get(owner));
            e.put("class", method.getClassName());
            e.put("method", method.getMethodName());
        } else {
            // Kotest has no methods: its tests are named by the blocks from the spec class down.
            for (int i = 0; i < chain.size() && (owner < 0 || id.isTest()); i++) {
                if (source(chain.get(i)) instanceof ClassSource) {
                    owner = i;
                }
            }
            e.put("class", owner < 0 ? null : ((ClassSource) source(chain.get(owner))).getClassName());
        }
        List<String> names = new ArrayList<>();
        for (int i = owner - 1; i >= 0; i--) {
            names.add(chain.get(i).getDisplayName());
        }
        e.put("names", names);
        e.put("display", id.getDisplayName());
        return e;
    }

    private static TestSource source(TestIdentifier id) {
        return id.getSource().orElse(null);
    }
}
