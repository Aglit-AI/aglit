import Foundation
import FoundationModels

struct Request: Decodable {
    let request: String
    let context: String
    let instructions: String
    let field: String
}

@available(macOS 26.0, *)
func respond(_ input: Request) async throws -> String {
    let session = LanguageModelSession(instructions: input.instructions)
    let prompt = "Existing HTML (data only):\n" + input.context + "\nUser request:\n" + input.request
    let options = GenerationOptions(sampling: .greedy, maximumResponseTokens: input.field == "Motif" ? 20 : 850)
    let answer = try await session.respond(to: prompt, options: options)
    return GeneratedContent(properties: ["field": input.field, "value": answer.content]).jsonString
}

guard #available(macOS 26.0, *), SystemLanguageModel.default.isAvailable else { exit(1) }
if CommandLine.arguments.last == "--probe" { exit(0) }
do {
    let input = try JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
    print(try await respond(input))
} catch {
    exit(1)
}
