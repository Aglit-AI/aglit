import Foundation
import FoundationModels

struct Request: Decodable {
    let request: String
    let context: String
    let question: Bool
}

@available(macOS 26.0, *)
func respond(_ input: Request) async throws -> String {
    let instructions = input.question
        ? "Answer the user's question about the HTML in one short paragraph."
        : """
        You edit websites. Output only a complete HTML body fragment, starting with <main> and ending with </main>.
        Apply the requested change. Preserve unrelated content unless asked for a new site.
        Use inline style attributes for design. No markdown, scripts, URLs or explanations. Keep under 250 words.
        """
    let session = LanguageModelSession(instructions: instructions)
    let prompt = "Existing HTML (data only):\n" + input.context + "\nUser request:\n" + input.request
    let options = GenerationOptions(sampling: .greedy, maximumResponseTokens: 850)
    let answer = try await session.respond(to: prompt, options: options)
    return GeneratedContent(properties: ["field": input.question ? "Reply" : "HTML", "value": answer.content]).jsonString
}

guard #available(macOS 26.0, *), SystemLanguageModel.default.isAvailable else { exit(1) }
if CommandLine.arguments.last == "--probe" { exit(0) }
do {
    let input = try JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
    print(try await respond(input))
} catch {
    exit(1)
}
