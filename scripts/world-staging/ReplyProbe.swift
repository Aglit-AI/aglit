import Foundation
import FoundationModels
print(SystemLanguageModel.default.availability)
for width in [1,2] {
 await withTaskGroup(of:Void.self) { group in
  for i in 0..<width {
   group.addTask {
    let session=LanguageModelSession(instructions:"You are a village blacksmith. Stay in character.")
    let t=Date()
    var first=0, words=0
    do {
     for try await part in session.streamResponse(to:"Traveler \(i) asks how to find the lost iron mine. Describe the landmarks in 90 words.",options:GenerationOptions(maximumResponseTokens:180)) {
      let count=part.content.split(whereSeparator:{$0.isWhitespace}).count
      if first==0 && count>0 {first=Int(-t.timeIntervalSinceNow*1000)}
      words=count
      if count>=60 {break}
     }
     print("width",width,"client",i,"first_ms",first,"words",words,"total_ms",Int(-t.timeIntervalSinceNow*1000))
    } catch {print(error)}
   }
  }
 }
}
