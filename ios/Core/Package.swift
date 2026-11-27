// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ZiweiCore",
    platforms: [.iOS(.v16), .macOS(.v12)],
    products: [.library(name: "ZiweiCore", targets: ["ZiweiCore"])],
    targets: [
        .target(name: "ZiweiCore"),
        .testTarget(name: "ZiweiCoreTests", dependencies: ["ZiweiCore"])
    ]
)
