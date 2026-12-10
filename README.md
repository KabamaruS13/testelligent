# Testelligent: Test Manager

A Unit Tests window for .NET and Python in VS Code, in the style of JetBrains Rider. It finds your tests, runs and debugs them, and shows the results in a tree with the output of each test beside it.

![The Unit Tests panel with a failed test, its output and environment variables](docs/screenshot.png)

| Language | Frameworks | Gherkin |
| --- | --- | --- |
| .NET (C#) | xUnit, NUnit, MSTest | Reqnroll |
| Python | pytest, unittest | behave, pytest-bdd |

## Features

- **Test tree.** Tests grouped by project, namespace and class, like Rider. Each node shows its result, how long it took and how many tests it holds. Theories, test cases and data rows show one child per case.
- **Run and debug.** Run or debug any node, all tests, or only the tests that failed. Stop a run at any time. Projects build first and run in parallel.
- **Output per test.** Select a test to see its failure message, its stack trace with clickable file links, and anything it wrote to the console.
- **Sessions.** Each run goes into a session tab, as in Rider. A new run reuses the current session unless you lock it, so you can keep a set of tests together. Right-click tests to append them to a session.
- **Environment variables.** Click the variables button to set variables for every run in the workspace, and more for one session that override them. Each variable has a checkbox, so you can turn it off without deleting it.
- **Filter, search and group.** Show only failed, passed, ignored or not-run tests (Alt+click a count to show only that kind). Search by name or category. Group by projects and namespaces, namespaces, categories, outcome, or a flat list.
- **In the editor.** Run icons beside each test and class, coloured by the last result, and **Run Unit Tests** / **Debug Unit Tests** in the editor's right-click menu run the test, class or file at the cursor. Results go stale (dimmed) when you change a file.
- **Gherkin scenarios.** Scenarios in `.feature` files are listed under their feature, by title, before any build. Each row of a Scenario Outline's examples is its own result, and tags become categories. Feature files get run icons on their `Feature:` and `Scenario:` lines, and a failure is shown at the scenario.
- **VS Code's Testing view.** Tests also appear there, so the built-in test commands and shortcuts work too.

![Run icons beside tests in the editor](docs/editor.png)

![A Reqnroll scenario outline with one result per example row](docs/reqnroll.png)

![Python tests from pytest and behave in one tree](docs/python.png)

## Requirements

For .NET:

- The [.NET SDK](https://dotnet.microsoft.com/download). Testelligent runs `dotnet build` and `dotnet test`.
- To **debug** tests, Microsoft's [C# extension](https://marketplace.visualstudio.com/items?itemName=ms-dotnettools.csharp), which provides the .NET debugger. Testelligent starts the tests and attaches the debugger to them, so breakpoints in tests and in Reqnroll step definitions are hit.

For Python:

- Python 3.9 or later with the test tool your project uses (pytest, behave or pytest-bdd; unittest is built in). Testelligent picks the project's virtual environment (`.venv`, `venv` or `env`), then the interpreter chosen in Microsoft's Python extension, then `python3`.
- To **debug** tests, Microsoft's [Python Debugger](https://marketplace.visualstudio.com/items?itemName=ms-python.debugpy) extension.

## Using it

Open a folder with test projects. For .NET, Testelligent looks for `.csproj` files that reference xUnit, NUnit, MSTest, Reqnroll or `Microsoft.NET.Test.Sdk`. For Python, it looks for test files, grouped by the closest folder with a `pyproject.toml`, `pytest.ini`, `setup.cfg`, `setup.py` or `tox.ini`, and for features with behave steps. Open the **Unit Tests** tab in the bottom panel (or run **Testelligent: Show Unit Tests**).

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
| `testelligent.disabledLanguages` | `[]` | Languages to leave alone: `dotnet`, `python`. |
| `testelligent.revealOnRun` | `true` | Show the Unit Tests panel when tests start. |
| `testelligent.testingIntegration` | `true` | Also show tests in VS Code's Testing view and run icons in the editor. Turn this off if C# Dev Kit already shows them. |

## Good to know

- Testelligent reads tests from source, so it needs no build to list them. Tests it cannot see in source, such as tests inherited from an abstract base class, appear after the first run.
- For .NET, only C# test projects are listed. F# and Visual Basic tests are not.
- For Python, tests are found by pytest's default names (`test*` functions, `Test*` classes). `python_files` and `testpaths` are followed; custom `python_functions` and `python_classes` are not, so such tests appear after the first run.
- Reqnroll support was tested with Reqnroll 3.3 on xUnit, NUnit and MSTest. Feature files must use English Gherkin keywords; files with another `# language:` are skipped. SpecFlow projects are recognised and use the same naming, but have not been tested.
- In NUnit projects, running one Scenario Outline also runs any other scenario in the same feature whose name starts with the same words, because of a limit in NUnit's test filter.
- Projects set up to run with the new Microsoft.Testing.Platform mode of `dotnet test` are not supported yet. The usual VSTest setup is.
- Results for projects that target several frameworks are combined into one result per test.
- Environment variables are stored with the workspace in VS Code, not in your project files.

## License

MIT. The panel's icons are [Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft, under CC BY 4.0.
