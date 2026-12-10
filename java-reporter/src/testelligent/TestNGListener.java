package testelligent;

import java.util.Arrays;
import java.util.Map;
import org.testng.IConfigurationListener;
import org.testng.ITestContext;
import org.testng.ITestListener;
import org.testng.ITestResult;

/** Reports TestNG tests. */
public final class TestNGListener implements ITestListener, IConfigurationListener {
    private final ThreadLocal<Report.Capture> capture = new ThreadLocal<>();
    private volatile Throwable broken;
    private volatile boolean onPlatform;

    @Override
    public void onTestStart(ITestResult result) {
        if (Report.ACTIVE && !onPlatform) {
            capture.set(Report.Capture.start());
        }
    }

    @Override
    public void onTestSuccess(ITestResult result) {
        report(result, "passed");
    }

    @Override
    public void onTestFailure(ITestResult result) {
        report(result, "failed");
    }

    @Override
    public void onTestFailedButWithinSuccessPercentage(ITestResult result) {
        report(result, "passed");
    }

    @Override
    public void onTestSkipped(ITestResult result) {
        // TestNG skips tests when their setup fails; that is a failure to the user.
        report(result, broken != null && !(result.getThrowable() instanceof org.testng.SkipException) ? "failed" : "skipped");
    }

    @Override
    public void onStart(ITestContext context) {
        // On the JUnit Platform, JUnitListener reports, and TestNG first does a dry run in which everything passes.
        for (StackTraceElement frame : new Throwable().getStackTrace()) {
            onPlatform |= frame.getClassName().startsWith("org.junit.");
        }
    }

    // Older versions of TestNG have no defaults for these.

    @Override
    public void onFinish(ITestContext context) {
    }

    @Override
    public void onConfigurationSuccess(ITestResult result) {
    }

    @Override
    public void onConfigurationSkip(ITestResult result) {
    }

    @Override
    public void onConfigurationFailure(ITestResult result) {
        broken = result.getThrowable();
    }

    private void report(ITestResult result, String outcome) {
        if (!Report.ACTIVE || onPlatform) {
            return;
        }
        Map<String, Object> e = Report.event();
        e.put("engine", "testng");
        e.put("class", result.getTestClass().getName());
        e.put("method", result.getMethod().getMethodName());
        Object[] parameters = result.getParameters();
        if (parameters != null && parameters.length > 0) {
            String text = Arrays.deepToString(parameters);
            e.put("names", Arrays.asList("(" + text.substring(1, text.length() - 1) + ")"));
        }
        e.put("outcome", outcome);
        e.put("ms", Math.max(0, result.getEndMillis() - result.getStartMillis()));
        Throwable error = result.getThrowable() != null ? result.getThrowable() : "failed".equals(outcome) ? broken : null;
        Report.failure(e, error);
        Report.Capture c = capture.get();
        if (c != null) {
            c.stop(e);
            capture.remove();
        }
        Report.emit(e);
    }
}
