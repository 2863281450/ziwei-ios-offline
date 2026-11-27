import XCTest
import Foundation
import ZiweiCore

final class ZiweiCoreTests: XCTestCase {
    private let fakeKey = "PUBLIC_TEST_ONLY_NOT_A_REAL_KEY"
    private func reject(_ block: () throws -> Void, status: Int? = nil, message: String? = nil, file: StaticString = #filePath, line: UInt = #line) {
        do { try block(); XCTFail("Expected a static safe failure", file: file, line: line) }
        catch let error as NativeFailure {
            if let status { XCTAssertEqual(error.status, status, file: file, line: line) }
            if let message { XCTAssertTrue(error.message.contains(message), file: file, line: line) }
            XCTAssertFalse(error.message.contains(fakeKey), file: file, line: line)
            XCTAssertFalse(error.message.contains("PRIVATE_PROVIDER"), file: file, line: line)
        } catch { XCTFail("Unexpected error type", file: file, line: line) }
    }
    private func payload(_ content: String = "  原始问题，不能添加前缀。  ") -> [String: Any] {
        ["messages": [["role": "system", "content": "传统文化娱乐，不作医疗投资预测。"], ["role": "user", "content": content]]]
    }
    private func event(_ text: String, extra: [String: Any] = [:]) throws -> String {
        var delta: [String: Any] = ["content": text]
        for (key, value) in extra { delta[key] = value }
        let data = try JSONSerialization.data(withJSONObject: ["choices": [["delta": delta]]])
        return "data: \(String(decoding: data, as: UTF8.self))\n\n"
    }
    private func parse(_ data: Data, split: Int? = nil, cap: Int = 4096) throws -> (String, String) {
        let parser = try SSETransformer(maxTokens: cap)
        var output = ""
        if let split {
            try parser.append(data.prefix(split), onDelta: { output += $0 })
            try parser.append(data.dropFirst(split), onDelta: { output += $0 })
        } else { try parser.append(data, onDelta: { output += $0 }) }
        let end = try parser.finish(onDelta: { output += $0 })
        return (output, end)
    }
    private func textFromOutput(_ output: String) throws -> String {
        try output.components(separatedBy: "\n").filter { $0.hasPrefix("data: ") }.map { line -> String in
            let object = try JSONSerialization.jsonObject(with: Data(line.dropFirst(6).utf8)) as! [String: Any]
            return (object["delta"] as! [String: String])["text"]!
        }.joined()
    }

    func testPublicDefaultsAndNoKey() {
        let defaults = AIConfig.defaults
        XCTAssertEqual(defaults.baseURL, "https://api.openai.com/v1")
        XCTAssertEqual(defaults.model, "gpt-6.2-sol")
        XCTAssertEqual(defaults.maxTokens, 4096)
        XCTAssertEqual(defaults.publicJSON["configured"] as? Bool, false)
        let configured = AIConfig(baseURL: defaults.baseURL, model: defaults.model, maxTokens: 8192, apiKey: fakeKey)
        XCTAssertEqual(Set(configured.publicJSON.keys), Set(["configured", "baseUrl", "model", "maxTokens"]))
        XCTAssertEqual(configured.publicJSON["configured"] as? Bool, true)
        XCTAssertFalse(String(describing: configured.publicJSON).contains(fakeKey))
    }
    func testURLsAndOrigins() throws {
        for base in ["https://example.invalid/v1", "http://localhost:8080/v1", "http://127.0.0.1:8080", "http://[::1]:8080"] {
            XCTAssertFalse(try AIValidation.baseURL(base).isEmpty)
        }
        XCTAssertEqual(try AIValidation.baseURL("https://example.invalid/v1/"), "https://example.invalid/v1")
        XCTAssertEqual(try AIValidation.origin("https://API.OPENAI.COM:443/v1"), "https://api.openai.com")
        XCTAssertEqual(try AIValidation.origin("http://localhost:80/"), "http://localhost")
        XCTAssertNotEqual(try AIValidation.origin("http://localhost:8080"), try AIValidation.origin("http://127.0.0.1:8080"))
        for base in ["http://external.invalid/v1", "http://127.1/v1", "http://localhost.evil.invalid", "http://169.254.169.254", "https://user:PRIVATE_PROVIDER@example.invalid", "https://example.invalid/?key=PRIVATE_PROVIDER", "https://example.invalid/#x", "file:///tmp/config", "javascript:alert(1)", "https://example.invalid:99999", "https://example.invalid\\other"] {
            reject({ _ = try AIValidation.baseURL(base) }, status: 400)
        }
    }
    func testCapsKeysAndModelIDs() throws {
        for cap in [256, 1600, 4096, 8192, 16384] { XCTAssertEqual(try AIValidation.maxTokens(cap), cap) }
        let invalidCaps: [Any] = [255, 16385, 4096.5, "4096", NSNull(), Double.nan, Double.infinity, true, false]
        for invalid in invalidCaps {
            reject({ _ = try AIValidation.maxTokens(invalid) }, status: 400, message: "生成上限")
        }
        let invalidKeys: [Any] = [NSNull(), 4, "", "bad key", "密钥", String(repeating: "k", count: 4097)]
        for invalid in invalidKeys {
            reject({ _ = try AIValidation.apiKey(invalid) }, status: 400)
        }
        XCTAssertEqual(try AIValidation.apiKey(fakeKey), fakeKey)
        XCTAssertTrue(AIValidation.validModelID("org/model-2.1:free@latest+chat"))
        for invalid in ["", "bad model", "中文", "model\n", String(repeating: "m", count: 129)] { XCTAssertFalse(AIValidation.validModelID(invalid)) }
        reject({ try AIValidation.requireFields(["apiKey": fakeKey, "chart": "must-not-forward"], allowed: ["apiKey"]) }, status: 400)
    }
    func testChatBudgetAndWhitelisting() throws {
        for cap in [256, 1600, 4096, 8192, 16384] {
            for model in ["deepseek-chat", "gpt-4o", "gpt-4.1-mini", "mock-model"] {
                let body = try AIValidation.chatBody(config: AIConfig(baseURL: "https://api.openai.com/v1", model: model, maxTokens: cap, apiKey: fakeKey), payload: payload())
                XCTAssertEqual(body["max_tokens"] as? Int, cap)
                XCTAssertNil(body["max_completion_tokens"]); XCTAssertNil(body["reasoning_effort"])
            }
            for model in ["gpt-5", "gpt-5.4", "o1", "o3-mini", "o4-mini", "gpt-6.2-sol", "openai/gpt-6.2-sol"] {
                let body = try AIValidation.chatBody(config: AIConfig(baseURL: "https://api.openai.com/v1", model: model, maxTokens: cap, apiKey: fakeKey), payload: payload())
                XCTAssertEqual(body["max_completion_tokens"] as? Int, cap); XCTAssertNil(body["max_tokens"])
                if model.contains("gpt-6") { XCTAssertEqual(body["reasoning_effort"] as? String, "low") }
            }
        }
        var input = payload(); input["model"] = "evil"; input["apiKey"] = "PRIVATE_PROVIDER"; input["baseUrl"] = "https://evil.invalid"; input["maxTokens"] = 16384
        let config = AIConfig(baseURL: "https://proxy.invalid/v1", model: "gpt-6.2-sol", maxTokens: 8192, apiKey: fakeKey)
        let body = try AIValidation.chatBody(config: config, payload: input)
        XCTAssertEqual(body["model"] as? String, config.model); XCTAssertEqual(body["max_completion_tokens"] as? Int, 8192)
        XCTAssertNil(body["apiKey"]); XCTAssertNil(body["baseUrl"]); XCTAssertNil(body["reasoning_effort"])
        XCTAssertEqual((body["messages"] as? [[String: String]])?.last?["content"], "  原始问题，不能添加前缀。  ")
        XCTAssertFalse(String(describing: body).contains("PRIVATE_PROVIDER"))
    }
    func testMessageLimitsAndRoles() throws {
        let invalidMessages: [Any] = [NSNull(), [Any](), Array(repeating: ["role": "user", "content": "x"], count: 27), [["role": "tool", "content": "x"]], [["role": "user", "content": ""]], [["role": "assistant", "content": "last"]], [["role": "user", "content": String(repeating: "a", count: 65537)]]]
        for bad in invalidMessages {
            reject({ _ = try AIValidation.messages(bad) }, status: 400)
        }
        reject({ _ = try AIValidation.messages([["role": "user", "content": String(repeating: "中", count: 45000)]]) }, status: 413)
        reject({ _ = try AIValidation.messages(Array(repeating: ["role": "user", "content": String(repeating: "a", count: 6000)], count: 26)) }, status: 413)
        let accepted = try AIValidation.messages(Array(repeating: ["role": "user", "content": String(repeating: "a", count: 5000), "privateExtra": fakeKey], count: 26))
        XCTAssertEqual(accepted.count, 26); XCTAssertEqual(Set(accepted[0].keys), Set(["role", "content"]))
    }
    func testModelFilteringSortingAndCap() throws {
        let raw: [String: Any] = ["data": [["id": "model-10"], ["id": "model-2"], ["id": "model-2"], ["id": fakeKey], ["id": "prefix-\(fakeKey)-suffix"], ["id": "bad id"], ["id": "中文"], ["id": String(repeating: "x", count: 129)], ["id": 2], [:]]]
        XCTAssertEqual(try AIValidation.modelIDs(data: JSONSerialization.data(withJSONObject: raw), apiKey: fakeKey), ["model-2", "model-10"])
        let large: [String: Any] = ["data": (1...2200).reversed().map { ["id": "model-\($0)"] }]
        let models = try AIValidation.modelIDs(data: JSONSerialization.data(withJSONObject: large), apiKey: fakeKey)
        XCTAssertEqual(models.count, 2000); XCTAssertEqual(models.first, "model-1"); XCTAssertEqual(models.last, "model-2000")
        for data in [Data("invalid PRIVATE_PROVIDER".utf8), Data("{}".utf8), Data("{\"data\":[]}".utf8), Data(repeating: 0x20, count: 1024 * 1024 + 1)] {
            reject({ _ = try AIValidation.modelIDs(data: data, apiKey: fakeKey) }, status: 502)
        }
        for status in [301, 302, 307, 400, 401, 403, 404, 405, 429, 500, 501] {
            let error = AIValidation.upstreamFailure(status: status, models: true)
            XCTAssertEqual(error.status, status == 429 ? 429 : 502)
            XCTAssertTrue(error.message.contains("HTTP \(status)")); XCTAssertTrue(error.message.contains("手动填写"))
            XCTAssertFalse(error.message.contains(fakeKey))
        }
    }
    func testUTF8EveryByteSplitAndLineEndings() throws {
        let source = try event("你好，世界🌟𠮷") + event("文化解读") + "data: [DONE]\n\n"
        for ending in ["\n", "\r\n", "\r"] {
            let bytes = Data(source.replacingOccurrences(of: "\n", with: ending).utf8)
            for split in 0...bytes.count {
                let result = try parse(bytes, split: split)
                XCTAssertEqual(try textFromOutput(result.0), "你好，世界🌟𠮷文化解读")
                XCTAssertEqual(result.1, "data: [DONE]\n\n")
                XCTAssertFalse(result.0.contains("choices"))
            }
            let parser = try SSETransformer(); var output = ""
            for byte in bytes { try parser.append(Data([byte]), onDelta: { output += $0 }) }
            XCTAssertEqual(try parser.finish(), "data: [DONE]\n\n")
            XCTAssertEqual(try textFromOutput(output), "你好，世界🌟𠮷文化解读")
        }
    }
    func testMultilineAndReasoningNeverForwarded() throws {
        let raw = ": heartbeat\n\ndata: {\"choices\":\ndata: [{\"delta\":{\"content\":\"中文\",\"reasoning_content\":\"PRIVATE_PROVIDER\"}}]}\n\ndata:[DONE]\n\n"
        let result = try parse(Data(raw.utf8), split: 1)
        XCTAssertEqual(try textFromOutput(result.0), "中文"); XCTAssertFalse(result.0.contains("PRIVATE_PROVIDER"))
        let parser = try SSETransformer()
        var output = ""
        try parser.append(Data("data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"PRIVATE_PROVIDER\"}}]}\n\ndata: [DONE]\n\n".utf8), onDelta: { output += $0 })
        reject({ _ = try parser.finish() }, status: 502, message: "可见解读")
        XCTAssertEqual(output, "")
    }
    func testTruncationFilteringAndEmptyNeverPretendDone() throws {
        for (reason, hint) in [("length", "8192 token"), ("content_filter", "安全策略")] {
            let parser = try SSETransformer(maxTokens: 8192); var output = ""
            let source = try event("部分内容") + "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"\(reason)\"}]}\n\ndata: [DONE]\n\n"
            reject({ try parser.append(Data(source.utf8), onDelta: { output += $0 }) }, status: 502, message: hint)
            XCTAssertTrue(output.contains("部分内容")); XCTAssertFalse(output.contains("[DONE]"))
        }
        for source in ["data: [DONE]\n\n", try event("   ") + "data: [DONE]\n\n", "data: {\"choices\":[]}\n\ndata: [DONE]\n\n"] {
            reject({ _ = try parse(Data(source.utf8)) }, status: 502, message: "可见解读")
        }
        reject({ _ = try parse(Data(try event("未完成").utf8)) }, status: 502, message: "结束标记")
        reject({ _ = try parse(Data("data: invalid\n\n".utf8)) }, status: 502, message: "格式无效")
        reject({ _ = try parse(Data("data: {\"error\":\"PRIVATE_PROVIDER\"}\n\n".utf8)) }, status: 502, message: "异常")
        reject({ _ = try parse(Data([0xc3, 0x28, 0x0a])) }, status: 502, message: "UTF-8")
    }
    func testSSEBoundaries() throws {
        let prefix = "{\"choices\":[{\"delta\":{\"content\":\""
        let suffix = "\"}}]}"
        let count = SSETransformer.maximumEventBytes - prefix.utf8.count - suffix.utf8.count
        let exact = "data: " + prefix + String(repeating: "a", count: count) + suffix + "\n\ndata: [DONE]\n\n"
        XCTAssertEqual(try textFromOutput(parse(Data(exact.utf8)).0).utf16.count, count)
        let excessive = "data: " + prefix + String(repeating: "a", count: count + 1) + suffix + "\n\n"
        reject({ _ = try parse(Data(excessive.utf8)) }, status: 502, message: "事件过大")
        let comment = ":" + String(repeating: "a", count: SSETransformer.maximumLineBytes - 1) + "\n" + (try event("ok")) + "data: [DONE]\n\n"
        XCTAssertEqual(try textFromOutput(parse(Data(comment.utf8)).0), "ok")
        reject({ _ = try parse(Data((":" + String(repeating: "a", count: SSETransformer.maximumLineBytes)).utf8)) }, status: 502, message: "缓冲过大")
        let chunk = try event(String(repeating: "a", count: 60000))
        let exactOutput = chunk + chunk + chunk + chunk + (try event(String(repeating: "a", count: 16000))) + "data: [DONE]\n\n"
        XCTAssertEqual(try textFromOutput(parse(Data(exactOutput.utf8)).0).utf16.count, SSETransformer.maximumOutputUTF16)
        reject({ _ = try parse(Data((chunk + chunk + chunk + chunk + (try event(String(repeating: "a", count: 16001))) + "data: [DONE]\n\n").utf8)) }, status: 502, message: "输出过长")
    }
}
