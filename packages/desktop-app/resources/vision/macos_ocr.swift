import CoreGraphics
import Foundation
import ImageIO
import Vision

struct VisionEntry: Codable {
  let text: String
  let confidence: Float
  let bbox: [Double]
}

struct VisionPayload: Codable {
  let width: Int
  let height: Int
  let entries: [VisionEntry]
}

func normalizeLanguageCodes(_ raw: String) -> [String] {
  return raw
    .split(separator: ",")
    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
    .filter { !$0.isEmpty }
    .map { value in
      if value.contains("-") {
        return value
      }
      if value.count == 2 {
        let lower = value.lowercased()
        let region = lower.uppercased()
        return "\(lower)-\(region)"
      }
      return value
    }
    .ifEmpty(defaultValue: ["en-US"])
}

extension Array {
  func ifEmpty(defaultValue: @autoclosure () -> [Element]) -> [Element] {
    return isEmpty ? defaultValue() : self
  }
}

func parseArguments() -> (imagePath: String, languages: [String]) {
  var imagePath: String?
  var languageRaw = "en-US"
  var index = 1
  let args = CommandLine.arguments
  while index < args.count {
    let arg = args[index]
    switch arg {
    case "--image", "-i":
      if index + 1 < args.count {
        imagePath = args[index + 1]
        index += 1
      }
    case "--lang":
      if index + 1 < args.count {
        languageRaw = args[index + 1]
        index += 1
      }
    default:
      break
    }
    index += 1
  }

  guard let resolvedImage = imagePath else {
    fputs("Missing --image parameter\n", stderr)
    exit(1)
  }

  return (resolvedImage, normalizeLanguageCodes(languageRaw))
}

let (imagePath, languages) = parseArguments()
let imageURL = URL(fileURLWithPath: imagePath)

guard let source = CGImageSourceCreateWithURL(imageURL as CFURL, nil),
  let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil)
else {
  fputs("Unable to load image at \(imagePath)\n", stderr)
  exit(1)
}

let request = VNRecognizeTextRequest()
request.recognitionLanguages = languages
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
request.minimumTextHeight = 0.001

let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
do {
  try handler.perform([request])
} catch {
  fputs("Vision request failed: \(error)\n", stderr)
  exit(1)
}

let observations = (request.results as? [VNRecognizedTextObservation]) ?? []
var entries: [VisionEntry] = []
entries.reserveCapacity(observations.count)

for observation in observations {
  guard let candidate = observation.topCandidates(1).first else {
    continue
  }

  let bbox = observation.boundingBox
  let width = Double(cgImage.width)
  let height = Double(cgImage.height)
  let x1 = bbox.origin.x * width
  let y1 = (1.0 - (bbox.origin.y + bbox.size.height)) * height
  let x2 = (bbox.origin.x + bbox.size.width) * width
  let y2 = (1.0 - bbox.origin.y) * height

  entries.append(
    VisionEntry(
      text: candidate.string,
      confidence: candidate.confidence,
      bbox: [x1, y1, x2, y2]
    )
  )
}

let payload = VisionPayload(width: cgImage.width, height: cgImage.height, entries: entries)
let encoder = JSONEncoder()
encoder.outputFormatting = [.prettyPrinted]

do {
  let data = try encoder.encode(payload)
  if let json = String(data: data, encoding: .utf8) {
    print(json)
  } else {
    fputs("Failed to encode OCR payload\n", stderr)
    exit(1)
  }
} catch {
  fputs("Failed to encode OCR payload: \(error)\n", stderr)
  exit(1)
}
