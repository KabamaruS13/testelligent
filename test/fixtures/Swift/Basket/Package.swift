// swift-tools-version:6.1
import PackageDescription

// CucumberSwift's Swift Testing runner: a plugin makes a test of each scenario when the tests build.
let package = Package(
    name: "Basket",
    dependencies: [.package(url: "https://github.com/cucumberswift/CucumberSwift.git", from: "6.10.0")],
    targets: [
        .target(name: "Basket"),
        .testTarget(
            name: "BasketTests",
            dependencies: ["Basket", .product(name: "CucumberSwiftTesting", package: "CucumberSwift")],
            exclude: ["Features", "Loose.feature"],
            plugins: [.plugin(name: "CucumberSwiftTestingPlugin", package: "CucumberSwift")]),
    ]
)
