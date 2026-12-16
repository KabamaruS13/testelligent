# Testelligent: Test Manager

A Unit Tests window for .NET, Java, Kotlin, Python, JavaScript, TypeScript, Swift and Go in VS Code, in the style of JetBrains Rider. It finds your tests, runs and debugs them, and shows the results in a tree with the output of each test beside it.

![The Unit Tests panel with a failed test, its output and environment variables](docs/screenshot.png)

| Language | Frameworks | Gherkin |
| --- | --- | --- |
| .NET (C#) | xUnit, NUnit, MSTest | Reqnroll |
| Java | JUnit 4 and later, TestNG | Cucumber-JVM |
| Kotlin | JUnit, kotlin.test, Kotest | Cucumber-JVM |
| Python | pytest, unittest | behave, pytest-bdd |
| JavaScript, TypeScript | Jest, Vitest, Mocha, Playwright Test | Cucumber.js |
| Swift (packages) | XCTest, Swift Testing | CucumberSwift |
| Go | `go test` (tests, examples, fuzz seeds), testify suites | godog |

## Features

- **Test tree.** Tests grouped by project, namespace and class, like Rider. Each node shows its result, how long it took and how many tests it holds. Theories, test cases and data rows show one child per case.
- **Run and debug.** Run or debug any node, all tests, or only the tests that failed. Stop a run at any time. Projects build first and run in parallel.
- **Output per test.** Select a test to see its failure message, its stack trace with clickable file links, and anything it wrote to the console.
- **Sessions.** Each run goes into a session tab, as in Rider. A new run reuses the current session unless you lock it, so you can keep a set of tests together. Right-click tests to append them to a session.
- **Environment variables.** Click the variables button to set variables for every run in the workspace, and more for one session that override them. Each variable has a checkbox, so you can turn it off without deleting it.
- **Filter, search and group.** Show only failed, passed, ignored or not-run tests (Alt+click a count to show only that kind). Search by name or category. Group by projects and namespaces, namespaces, categories, outcome, or a flat list.
- **In the editor.** Run icons beside each test and class, coloured by the last result, and **Run Unit Tests** / **Debug Unit Tests** in the editor's right-click menu run the test, class or file at the cursor. Results go stale (dimmed) when you change a file.
- **Gherkin scenarios.** Scenarios in `.feature` files are listed under their feature, by title, before any build. Each row of a Scenario Outline's examples is its own result, and tags become categories. Feature files get run icons on their `Feature:` and `Scenario:` lines, and a failure is shown at the scenario.
- **Test discovery.** See what was found in each project, which rules decided it and where they come from: your config, the tool's default or a setting. Pick any file to see why its tests are or are not listed.
- **VS Code's Testing view.** Tests also appear there, so the built-in test commands and shortcuts work too.

![Run icons beside tests in the editor](docs/editor.png)

![A Reqnroll scenario outline with one result per example row](docs/reqnroll.png)

![Python tests from pytest and behave in one tree](docs/python.png)

![Jest, Vitest, Mocha, Playwright and Cucumber.js tests in one tree](docs/javascript.png)

![Java and Kotlin tests from Gradle and Maven in one tree](docs/java.png)

## Requirements

For .NET:

- The [.NET SDK](https://dotnet.microsoft.com/download). Testelligent runs `dotnet build` and `dotnet test`.
- To **debug** tests, Microsoft's [C# extension](https://marketplace.visualstudio.com/items?itemName=ms-dotnettools.csharp), which provides the .NET debugger. Testelligent starts the tests and attaches the debugger to them, so breakpoints in tests and in Reqnroll step definitions are hit.

For Java and Kotlin:

- A JDK, and Gradle or Maven. Testelligent uses the project's `gradlew` or `mvnw` if there is one. Tested with Gradle 7.6, Maven 3.8, JUnit 4.13, 5.12 and 6.1, TestNG 7.12, Kotest 5.9 and Cucumber-JVM 7 and 8, on Java 17.
- To **debug** tests, Microsoft's [Debugger for Java](https://marketplace.visualstudio.com/items?itemName=vscjava.vscode-java-debug) and Red Hat's [Language Support for Java](https://marketplace.visualstudio.com/items?itemName=redhat.java), which it relies on. The first debug run after opening a project waits until the latter has read it. Breakpoints also work in Kotlin files, as long as the file is named after its class.

For Python:

- Python 3.9 or later with the test tool your project uses (pytest, behave or pytest-bdd; unittest is built in). Testelligent picks the project's virtual environment (`.venv`, `venv` or `env`), then the interpreter chosen in Microsoft's Python extension, then `python3`.
- To **debug** tests, Microsoft's [Python Debugger](https://marketplace.visualstudio.com/items?itemName=ms-python.debugpy) extension.

For JavaScript and TypeScript:

- Node.js, and the framework installed in the project (`npm install` or similar). Tested with Jest 27 to 30, Vitest 1 to 5, Mocha 10 to 12, Playwright Test 1.66 and Cucumber.js 9 and 13.
- Debugging needs nothing extra: it uses VS Code's own JavaScript debugger.

For Swift:

- A Swift package (`Package.swift`) and the Swift toolchain. Testelligent runs `swift test`. Tested with Swift 6.4 from Xcode 27.2 on macOS.
- To **debug** tests, LLVM's [LLDB DAP](https://marketplace.visualstudio.com/items?itemName=llvm-vs-code-extensions.lldb-dap) extension. Debugging works on macOS with Xcode, which provides `lldb-dap`.

For Go:

- A Go module (`go.mod`) and Go 1.20 or later. Testelligent runs `go test -json`. Tested with Go 1.27, testify 1.12 and godog 0.16.
- To **debug** tests, the Go team's [Go](https://marketplace.visualstudio.com/items?itemName=golang.go) extension, with a Delve that supports your Go version (the Go extension offers to install or update it). Tested with Delve 1.27.

## Using it

Open a folder with test projects. For .NET, Testelligent looks for `.csproj` files that reference xUnit, NUnit, MSTest, Reqnroll or `Microsoft.NET.Test.Sdk`. For Java and Kotlin, it looks for Gradle and Maven modules with tests in `src/test` (or other `src/…Test` folders). For Python, it looks for test files, grouped by the closest folder with a `pyproject.toml`, `pytest.ini`, `setup.cfg`, `setup.py` or `tox.ini`, and for features with behave steps. For JavaScript and TypeScript, it looks for packages (`package.json`) that depend on one of the frameworks or have its config file; packages in a monorepo can share the one at the root. For Swift, it looks for packages with test targets, and for feature files in test targets that use CucumberSwift. For Go, it looks for modules (`go.mod`) and their `_test.go` files, and for the feature files of tests that run godog. Open the **Unit Tests** tab in the bottom panel (or run **Testelligent: Show Unit Tests**).

In the tree:

| Action | How |
| --- | --- |
| Run selected tests | Enter, or the Run button |
| Debug selected tests | Shift+Enter, or the Debug button |
| Go to the test's source | Double-click or F4 |
| Remove from session | Delete (in a session tab) |
| More actions | Right-click |

Double-click a session tab to rename it.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `testelligent.dotnetPath` | empty | Path to `dotnet`. Empty uses the one on your PATH. |
| `testelligent.buildBeforeRun` | `true` | Build test projects before running them. |
| `testelligent.parallelProjects` | `4` | How many test projects run at once. Debugging runs one at a time. |
| `testelligent.extraTestArguments` | `[]` | Extra arguments for `dotnet test`, such as `["--settings", "test.runsettings"]`. |
| `testelligent.python.interpreterPath` | empty | The Python that runs the tests. Empty finds it as described above. |
| `testelligent.python.framework` | `auto` | `auto`, `pytest` or `unittest`. `auto` uses pytest when a project mentions or configures it. |
| `testelligent.python.pytestArguments` | `[]` | Extra arguments for pytest, such as `["-n", "auto"]`. |
| `testelligent.python.behaveArguments` | `[]` | Extra arguments for behave, such as `["--tags", "not @slow"]`. |
| `testelligent.javascript.nodePath` | empty | The `node` that runs the tests. Empty uses the one on your PATH. |
| `testelligent.javascript.extraArguments` | `{}` | Extra arguments per framework, such as `{ "jest": ["--config", "jest.unit.js"], "playwright": ["--project", "chromium"] }`. |
| `testelligent.java.home` | empty | The JDK for Gradle and Maven, as `JAVA_HOME`. Empty uses your environment's. |
| `testelligent.java.gradleCommand`, `testelligent.java.mavenCommand` | empty | The build commands. Empty uses the project's wrapper, or `gradle` and `mvn` from your PATH. |
| `testelligent.java.gradleArguments`, `testelligent.java.mavenArguments` | `[]` | Extra arguments, such as `["--offline"]` or `["-Pfast"]`. |
| `testelligent.swift.path` | empty | The `swift` command. Empty uses the one on your PATH. |
| `testelligent.swift.testArguments` | `[]` | Extra arguments for `swift test`, such as `["--configuration", "release"]`. |
| `testelligent.go.path` | empty | The `go` command. Empty uses the one on your PATH. |
| `testelligent.go.testArguments` | `[]` | Extra arguments for `go test`, such as `["-count=1"]`, `["-tags=integration"]` or `["-race"]`. Debugging passes on only `-tags`. |
| `testelligent.disabledLanguages` | `[]` | Languages to leave alone: `dotnet`, `java`, `python`, `javascript`, `swift`, `go`. |
| `testelligent.revealOnRun` | `true` | Show the Unit Tests panel when tests start. |
| `testelligent.testingIntegration` | `true` | Also show tests in VS Code's Testing view and run icons in the editor. Turn this off if C# Dev Kit already shows them. |

## If a test is missing

Run **Testelligent: Show Test Discovery** (also the magnifying glass in the Unit Tests toolbar), then **Choose a File**. Or right-click the file in VS Code's Explorer and pick **Explain Test Discovery for File**. The page goes through what decides whether the file is read for tests and stops at the reason it is not, such as a file name that does not match your Jest config, with a link to the config. It updates when you change the config.

The page only shows the rules. To change them, edit the config it links to.

## Good to know

- Testelligent reads tests from source, so it needs no build to list them. Tests it cannot see in source, such as tests inherited from an abstract base class, appear after the first run.
- For .NET, only C# test projects are listed. F# and Visual Basic tests are not.
- For Python, tests are found by pytest's default names (`test*` functions, `Test*` classes). `python_files` and `testpaths` are followed; custom `python_functions` and `python_classes` are not, so such tests appear after the first run.
- For Java and Kotlin, a run is a normal Gradle or Maven run, so it compiles first. Modules of one build run in a single command. Testelligent adds a small reporter to that run and changes nothing in your project.
- Gradle and Maven cannot pick single tests inside a Kotest spec. Choosing one runs its top-level block; choosing tests in several blocks runs the whole spec classes.
- Cucumber scenarios in Java and Kotlin need a class that runs them (`@Suite` with `@IncludeEngines("cucumber")`, or `@RunWith(Cucumber.class)`). If a module has several, chosen scenarios run with the one closest to the feature file.
- Android's local unit tests use the `testDebugUnitTest` task; this has not been tested.
- For JavaScript and TypeScript, tests made inside helper functions and tests with computed names get their final names after the first run. Test file patterns are read from the config when they are written out there; patterns built in code fall back to the framework's defaults. Yarn Plug'n'Play, which has no `node_modules`, is not supported yet.
- Playwright tests that run in several browsers show one result per browser.
- Besides `playwright.config.*`, Playwright configs with a name of their own are found, such as `playwright.integration.config.js`. Each is a project of its own in the tree and its tests run with it; configs of one package run one after another. `testDir`, `testMatch` and `testIgnore` are read from the config without running it, so values that only code can tell are not seen. A test file that several configs take is listed once: under the one with the closest `testDir`, then one with a `testMatch` for it, then `playwright.config.*`. Component testing (`playwright-ct.config.*`) is not supported.
- CucumberSwift support was tested with CucumberSwift 6.10, with both its runners: `CucumberSwift` (XCTest) and `CucumberSwiftTesting` (Swift Testing). Scenarios are chosen with CucumberSwift's `CUCUMBER_SCENARIOS` setting. Its XCTest runner cannot be combined with `swift test --filter`, so running scenarios of that runner also runs the package's other XCTest tests; only the chosen tests' results are shown. The reason a scenario was skipped is not in CucumberSwift's report, so it is not shown.
- For Swift, Xcode projects (`.xcodeproj`) without a `Package.swift` are not supported; nor are tests that only run on iOS. Swift Testing tests with arguments show one result per set of arguments. What tests print shows in the Testelligent output, not per test, because Swift holds printed text back until the tests end. Running Swift tests was tested on macOS only; Linux should work but has not been tried, and debugging needs macOS.
- For Go, tests are grouped by package, and testify suites show as classes with their test methods. Subtests started with `t.Run` (such as table-driven cases) show as one result each under their test. Running a single subtest runs its whole test. Go caches the results of packages whose tests passed, as it always does; add `-count=1` to `testelligent.go.testArguments` to run them every time.
- A test that panics stops its package, so the tests after it in that package have no result. Files with build constraints (`//go:build`) are listed even when they would not be built; pass `-tags` in `testelligent.go.testArguments` to run them.
- godog scenarios are listed when a test runs `godog.TestSuite` with `TestingT` set, as godog suggests; the feature paths are read from `Paths` when it is written out in the code, else `features`. godog runs each scenario as a subtest named after it, and Testelligent works out those names the way Go does. With `Randomize` or `Concurrency` in godog's options, scenarios with the same title may get each other's results. A scenario that skips itself shows as passed, because godog reports it to `go test` that way.
- Reqnroll support was tested with Reqnroll 3.3 on xUnit, NUnit and MSTest. Feature files must use English Gherkin keywords; files with another `# language:` are skipped. SpecFlow projects are recognised and use the same naming, but have not been tested.
- In NUnit projects, running one Scenario Outline also runs any other scenario in the same feature whose name starts with the same words, because of a limit in NUnit's test filter.
- Projects set up to run with the new Microsoft.Testing.Platform mode of `dotnet test` are not supported yet. The usual VSTest setup is.
- Results for projects that target several frameworks are combined into one result per test.
- Environment variables are stored with the workspace in VS Code, not in your project files.

## License

MIT. The panel's icons are [Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft, under CC BY 4.0. Other bundled software is listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
