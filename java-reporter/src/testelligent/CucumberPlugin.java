package testelligent;

import io.cucumber.plugin.ConcurrentEventListener;
import io.cucumber.plugin.event.EventPublisher;
import io.cucumber.plugin.event.HookTestStep;
import io.cucumber.plugin.event.PickleStepTestStep;
import io.cucumber.plugin.event.Result;
import io.cucumber.plugin.event.Status;
import io.cucumber.plugin.event.TestCaseFinished;
import io.cucumber.plugin.event.TestCaseStarted;
import io.cucumber.plugin.event.TestStepFinished;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/** Reports Cucumber scenarios by file and line, whatever runs them. */
public final class CucumberPlugin implements ConcurrentEventListener {
    private final Map<UUID, Report.Capture> captures = new ConcurrentHashMap<>();
    private final Map<UUID, StringBuilder> steps = new ConcurrentHashMap<>();
    private final Map<UUID, String> broken = new ConcurrentHashMap<>();

    @Override
    public void setEventPublisher(EventPublisher publisher) {
        publisher.registerHandlerFor(TestCaseStarted.class, event -> {
            captures.put(event.getTestCase().getId(), Report.Capture.start());
            steps.put(event.getTestCase().getId(), new StringBuilder());
        });
        publisher.registerHandlerFor(TestStepFinished.class, event -> {
            UUID id = event.getTestCase().getId();
            Result result = event.getResult();
            String name = null;
            if (event.getTestStep() instanceof PickleStepTestStep) {
                PickleStepTestStep step = (PickleStepTestStep) event.getTestStep();
                name = step.getStep().getKeyword().trim() + " " + step.getStep().getText();
            } else if (event.getTestStep() instanceof HookTestStep && !result.getStatus().isOk()) {
                name = ((HookTestStep) event.getTestStep()).getHookType() + " hook";
            }
            if (name == null) {
                return;
            }
            steps.get(id).append(name).append(" ... ").append(result.getStatus().name().toLowerCase()).append('\n');
            if (!result.getStatus().isOk() && result.getStatus() != Status.SKIPPED) {
                broken.putIfAbsent(id, name);
            }
        });
        publisher.registerHandlerFor(TestCaseFinished.class, event -> {
            UUID id = event.getTestCase().getId();
            Result result = event.getResult();
            Status status = result.getStatus();
            Map<String, Object> e = Report.event();
            e.put("engine", "cucumber");
            e.put("uri", event.getTestCase().getUri().toString());
            e.put("line", event.getTestCase().getLocation().getLine());
            e.put("outcome", status == Status.PASSED ? "passed" : status == Status.SKIPPED ? "skipped" : "failed");
            e.put("ms", result.getDuration().toNanos() / 1e6);
            Report.failure(e, status == Status.SKIPPED ? null : result.getError());
            String step = broken.remove(id);
            if (step != null) {
                String reason = status == Status.UNDEFINED ? "No step definition matches." : status == Status.PENDING ? "The step is still pending." : String.valueOf(e.get("message"));
                e.put("message", step + "\n" + reason);
            }
            captures.remove(id).stop(e);
            String printed = String.valueOf(e.get("out"));
            e.put("out", steps.remove(id) + (printed.isEmpty() ? "" : "\n" + printed));
            Report.emit(e);
        });
    }
}
