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
request.recognitionLevel = .accurate
request.recognitionLanguages = ["en-US"]
request.usesLanguageCorrection = false
try VNImageRequestHandler(cgImage: image).perform([request])
let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ").lowercased()
let matches = text.contains("enter iphone passcode") && text.contains("xctest") && text.contains("enable ui automation")
print(matches ? "xctest-passcode" : "other")
