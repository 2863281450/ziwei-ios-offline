import Foundation
import ZiweiCore

/// A bounded request owned by the WebView bridge. Implementations serialize events and clean up once.
protocol NativeOperation: AnyObject {
    var isCancelled: Bool { get }
    func attach(_ task: URLSessionTask)
    func headers(status: Int, contentType: String)
    func chunk(_ text: String)
    func end()
    func fail(_ failure: NativeFailure)
}
