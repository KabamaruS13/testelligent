# Changelog

## Unreleased

- **Test Discovery** page: what was found in each project, the rules that decided it and where each comes from. Pick a file to see why its tests are or are not listed. For every language.

## 0.2.1

- Playwright configs with a name of their own, such as `playwright.integration.config.js`, are found, and their tests run with them.
- Playwright's `testMatch` and `testIgnore` are followed, so tests with other file names than `*.spec` and `*.test` are listed.

## 0.2.0

- Java and Kotlin, with Gradle and Maven: JUnit 4 and later, TestNG, kotlin.test and Kotest, with one result per set of parameters. Modules of one build run together.
- Gherkin in Java and Kotlin: Cucumber-JVM scenarios.
- Python: pytest and unittest tests, with marks as categories, and one result per parameter set or subtest.
- Gherkin in Python: behave and pytest-bdd scenarios, listed by title under their feature.
- JavaScript and TypeScript: Jest, Vitest, Mocha and Playwright Test, with one result per row of `each` tests and per browser project.
- Gherkin in JavaScript: Cucumber.js scenarios.
- Swift packages: XCTest and Swift Testing, with tags as categories and one result per set of arguments. Debugging uses LLDB DAP.
- Gherkin in Swift: CucumberSwift scenarios, with its XCTest runner or its Swift Testing runner.
- Go: `go test` tests, examples and fuzz seeds, testify suites as classes, and one result per subtest. Debugging uses the Go extension.
- Gherkin in Go: godog scenarios.
- One run can mix languages.
- New settings to pick the Python interpreter and framework and the Node.js command, pass extra arguments, and switch a language off.

## 0.1.1

- Published as **Testelligent: Test Manager** (`KabamaruS13.testelligent-test-manager`).
- Debugging goes straight to your breakpoints. Before, the test host paused once in its own code right after the debugger attached, so each debug run needed an extra Continue.

## 0.1.0

First version.

- Unit Tests panel in the style of JetBrains Rider: test tree by project, namespace and class, with status, duration and counts.
- Finds xUnit, NUnit and MSTest tests by reading C# source, so tests appear before the first build.
- Run, debug, run all and rerun failed tests; stop a run.
- Output pane with the failure message, clickable stack trace and the test's output.
- Sessions: each run opens or reuses a session tab; lock a session to keep it; append tests to sessions.
- Environment variables for the whole workspace and per session, each with an on/off switch.
- Filter by result, search, and group by projects, namespaces, categories, outcome or a flat list.
- Run icons beside tests in the editor and tests in VS Code's Testing view.
- Reqnroll: scenarios from `.feature` files, with example rows of outlines as separate results, tags as categories and run icons in feature files.
