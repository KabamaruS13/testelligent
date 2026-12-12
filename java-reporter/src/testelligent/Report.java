package testelligent;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.io.PrintStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.nio.file.StandardOpenOption;
import java.util.LinkedHashMap;
import java.util.Map;

/** Writes one JSON object per line to the file Testelligent reads while tests run. */
final class Report {
    private static final int LIMIT = 40000;
    private static final String TARGET = System.getenv("TESTELLIGENT_REPORT");

    static final boolean ACTIVE = TARGET != null && !TARGET.isEmpty();

    private Report() {
    }

    /** Starts an event; the folder tells which module of a build it came from. */
    static Map<String, Object> event() {
        Map<String, Object> e = new LinkedHashMap<>();
        e.put("dir", System.getProperty("user.dir"));
        return e;
    }

    static void failure(Map<String, Object> e, Throwable error) {
        if (error == null) {
            return;
        }
        String message = error.getMessage();
        e.put("message", message == null || message.isEmpty() ? error.getClass().getName() : message);
        StringWriter trace = new StringWriter();
        error.printStackTrace(new PrintWriter(trace));
        e.put("stack", trace.toString());
    }

    static synchronized void emit(Map<String, Object> e) {
        if (!ACTIVE) {
            return;
        }
        StringBuilder json = new StringBuilder("{");
        for (Map.Entry<String, Object> entry : e.entrySet()) {
            if (entry.getValue() == null) {
                continue;
            }
            if (json.length() > 1) {
                json.append(',');
            }
            value(json, entry.getKey());
            json.append(':');
            value(json, entry.getValue());
        }
        json.append("}\n");
        try {
            Files.write(Paths.get(TARGET), json.toString().getBytes(StandardCharsets.US_ASCII), StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        } catch (IOException problem) {
            System.err.println("Testelligent could not report a result: " + problem);
        }
    }

    private static void value(StringBuilder json, Object v) {
        if (v instanceof Number || v instanceof Boolean) {
            json.append(v);
        } else if (v instanceof Iterable) {
            json.append('[');
            String separator = "";
            for (Object x : (Iterable<?>) v) {
                json.append(separator);
                value(json, x);
                separator = ",";
            }
            json.append(']');
        } else {
            String s = v.toString();
            if (s.length() > LIMIT) {
                s = s.substring(0, LIMIT) + "\n...";
            }
            json.append('"');
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                if (c == '"' || c == '\\') {
                    json.append('\\').append(c);
                } else if (c == '\n') {
                    json.append("\\n");
                } else if (c < ' ' || c > '~') {
                    json.append(String.format("\\u%04x", (int) c));
                } else {
                    json.append(c);
                }
            }
            json.append('"');
        }
    }

    /** Keeps what each test prints, while still passing it on. Threads a test starts count as the test. */
    static final class Capture {
        private static final InheritableThreadLocal<Capture> CURRENT = new InheritableThreadLocal<>();
        private static boolean installed;

        private final ByteArrayOutputStream out = new ByteArrayOutputStream();
        private final ByteArrayOutputStream err = new ByteArrayOutputStream();

        static Capture start() {
            install();
            Capture c = new Capture();
            CURRENT.set(c);
            return c;
        }

        void stop(Map<String, Object> e) {
            CURRENT.remove();
            e.put("out", text(out));
            e.put("err", text(err));
        }

        private static String text(ByteArrayOutputStream bytes) {
            synchronized (bytes) {
                return new String(bytes.toByteArray(), StandardCharsets.UTF_8);
            }
        }

        private static synchronized void install() {
            if (!installed) {
                installed = true;
                System.setOut(tee(System.out, true));
                System.setErr(tee(System.err, false));
            }
        }

        private static PrintStream tee(PrintStream real, boolean standard) {
            OutputStream both = new OutputStream() {
                @Override
                public void write(int b) {
                    write(new byte[] {(byte) b}, 0, 1);
                }

                @Override
                public void write(byte[] b, int from, int length) {
                    real.write(b, from, length);
                    Capture c = CURRENT.get();
                    if (c != null) {
                        ByteArrayOutputStream kept = standard ? c.out : c.err;
                        synchronized (kept) {
                            if (kept.size() < LIMIT) {
                                kept.write(b, from, length);
                            }
                        }
                    }
                }

                @Override
                public void flush() {
                    real.flush();
                }
            };
            try {
                return new PrintStream(both, true, "UTF-8");
            } catch (java.io.UnsupportedEncodingException impossible) {
                return real;
            }
        }
    }
}
