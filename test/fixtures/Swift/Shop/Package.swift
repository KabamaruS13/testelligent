// swift-tools-version:6.1
import PackageDescription

// CucumberSwift's XCTest runner: scenarios become tests while the tests run.
let package = Package(
    name: "Shop",
    dependencies: [.package(url: "https://github.com/cucumberswift/CucumberSwift.git", from: "6.10.0")],
    targets: [
        .target(name: "Shop"),
        .testTarget(
            name: "ShopTests",
            dependencies: ["Shop", .product(name: "CucumberSwift", package: "CucumberSwift")],
            resources: [.copy("Features")]),
    ]
)
