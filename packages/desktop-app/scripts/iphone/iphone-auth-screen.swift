import Foundation
import Vision
import ImageIO

// Return only a classification; never OCR text or image bytes to callers/logs.
if CommandLine.arguments.contains("--warmup") { print("ready"); exit(0) }
let data = FileHandle.standardInput.readDataToEndOfFile()
guard data.count > 0, data.count < 20_000_000,
      let source = CGImageSourceCreateWithData(data as CFData, nil),
      let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { exit(2) }
let request = VNRecognizeTextRequest()
// The prompt is large system text. Fast recognition keeps this check bounded
// when the full Vision language model does not initialize on the host.
request.recognitionLevel = .fast
request.recognitionLanguages = ["en-US"]
request.usesLanguageCorrection = false
try VNImageRequestHandler(cgImage: image).perform([request])
let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ").lowercased()
let words = text.components(separatedBy: CharacterSet.alphanumerics.inverted)
  .filter { !$0.isEmpty }
  .joined(separator: " ")
let hasTitle = words.contains("enter iphone passcode")
let hasXCTest = words.split(separator: " ").contains("xctest")
// Vision can confuse the final capital I with lowercase l in Apple's "UI" label.
// Still require the exact passcode title, XCTest name, and automation subtitle.
let hasSubtitle = words.contains("enable ui automation") || words.contains("enable ul automation")
let matches = hasTitle && hasXCTest && hasSubtitle
print(matches ? "xctest-passcode" : "other")
