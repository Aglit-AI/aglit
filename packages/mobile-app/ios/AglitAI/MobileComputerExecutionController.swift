@preconcurrency import BackgroundTasks
import Foundation
import UIKit

/// Grants execution time only to work explicitly started by the foreground user.
/// This owns no credentials, stored jobs, retries or automatic background launches.
@MainActor
final class MobileComputerExecutionController {
  enum Failure: LocalizedError {
    case invalidRequest, notForeground, protectedDataUnavailable, duplicate, cancelled

    var code: String {
      switch self {
      case .notForeground: return "EXECUTION_FOREGROUND_REQUIRED"
      default: return "execution_start"
      }
    }

    var errorDescription: String? {
      switch self {
      case .invalidRequest: return "A valid request ID and short task title are required."
      case .notForeground: return "Start the mobile computer request while the app is active."
      case .protectedDataUnavailable: return "Unlock the phone before starting a mobile computer request."
      case .duplicate: return "This mobile computer request is already running."
      case .cancelled: return "The mobile computer execution request was cancelled."
      }
    }
  }

  private final class Execution {
    let id: String
    let title: String
    let taskIdentifier: String
    var completion: ((Result<String, Error>) -> Void)?
    var fallback = UIBackgroundTaskIdentifier.invalid
    var continuedTask: BGTask?
    var admissionDeadline: DispatchWorkItem?
    var submission: DispatchWorkItem?
    var acceptingContinued = true
    var submitted = false
    var mode: String?
    var completedSteps: Int64 = 0

    init(id: String, title: String, taskIdentifier: String,
         completion: @escaping (Result<String, Error>) -> Void) {
      self.id = id
      self.title = title
      self.taskIdentifier = taskIdentifier
      self.completion = completion
    }

    deinit {
      admissionDeadline?.cancel()
      submission?.cancel()
      let backgroundIdentifier = fallback
      let task = continuedTask
      let identifier = taskIdentifier
      DispatchQueue.main.async {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
        task?.expirationHandler = nil
        task?.setTaskCompleted(success: false)
        if backgroundIdentifier != .invalid { UIApplication.shared.endBackgroundTask(backgroundIdentifier) }
      }
    }
  }

  private var executions: [String: Execution] = [:]
  private var observers: [NSObjectProtocol] = []
  private let expired: (String, String) -> Void
  private let changed: (String, String, Bool) -> Void

  init(changed: @escaping (String, String, Bool) -> Void = { _, _, _ in }, expired: @escaping (String, String) -> Void) {
    self.expired = expired
    self.changed = changed
    observers = [
      NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification,
        object: nil, queue: .main) { [weak self] _ in
          MainActor.assumeIsolated { self?.enteredBackground() }
        },
      NotificationCenter.default.addObserver(forName: UIApplication.protectedDataWillBecomeUnavailableNotification,
        object: nil, queue: .main) { [weak self] _ in
          MainActor.assumeIsolated { self?.expireAll(reason: "protected_data_unavailable") }
        },
    ]
  }

  deinit {
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
  }

  func begin(id: String, title: String, completion: @escaping (Result<String, Error>) -> Void) {
    guard !id.isEmpty, id.count <= 256, !title.isEmpty, title.count <= 120,
          id.rangeOfCharacter(from: .controlCharacters) == nil,
          title.rangeOfCharacter(from: .controlCharacters) == nil,
          let bundleID = Bundle.main.bundleIdentifier else {
      completion(.failure(Failure.invalidRequest)); return
    }
    guard UIApplication.shared.applicationState == .active else {
      completion(.failure(Failure.notForeground)); return
    }
    guard UIApplication.shared.isProtectedDataAvailable else {
      completion(.failure(Failure.protectedDataUnavailable)); return
    }
    guard executions[id] == nil else { completion(.failure(Failure.duplicate)); return }

    let execution = Execution(id: id, title: title,
      taskIdentifier: bundleID + ".mobile-computer." + UUID().uuidString,
      completion: completion)
    executions[id] = execution
    execution.fallback = UIApplication.shared.beginBackgroundTask(withName: "Mobile computer request") { [weak self, weak execution] in
      DispatchQueue.main.async {
        guard let self, let execution, self.executions[id] === execution,
              execution.fallback != .invalid else { return }
        self.endFallback(execution)
        if UIApplication.shared.applicationState == .background {
          self.expire(execution, reason: "background_time_expired")
        } else if execution.mode != nil {
          self.setMode(execution, "foreground")
        }
      }
    }

    // Provider work can start now. Admission of a stronger OS grant must never
    // add scheduler latency to the first message or claim a grant prematurely.
    setMode(execution, execution.fallback == .invalid ? "foreground" : "limited")
    resolve(execution, result: .success(execution.mode!))
    if #available(iOS 26.0, *) {
      DispatchQueue.main.async { [weak self, weak execution] in
        guard let self, let execution, self.executions[id] === execution,
              execution.acceptingContinued else { return }
        guard UIApplication.shared.applicationState == .active else {
          self.useFallback(execution); return
        }
        self.requestContinued(execution)
      }
    } else {
      execution.acceptingContinued = false
    }
  }

  func mode(id: String) -> String? { executions[id]?.mode }

  private func setMode(_ execution: Execution, _ mode: String) {
    guard executions[execution.id] === execution, execution.mode != mode else { return }
    execution.mode = mode
    changed(execution.id, mode, true)
  }

  func progress(id: String) {
    guard let execution = executions[id], execution.completedSteps < Int64.max - 1 else { return }
    execution.completedSteps += 1
    if #available(iOS 26.0, *), let task = execution.continuedTask as? BGContinuedProcessingTask {
      // A model/tool receipt proves one completed step, not an estimated percent.
      task.progress.completedUnitCount = execution.completedSteps
      task.updateTitle(execution.title, subtitle: "\(execution.completedSteps) completed steps")
    }
  }

  func end(id: String, success: Bool) {
    guard let execution = executions.removeValue(forKey: id) else { return }
    changed(id, "ended", false)
    cleanup(execution, success: success)
    resolve(execution, result: .failure(Failure.cancelled))
  }

  func invalidate() {
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers.removeAll()
    for id in Array(executions.keys) { end(id: id, success: false) }
  }

  @available(iOS 26.0, *)
  private func requestContinued(_ execution: Execution) {
    let identifier = execution.taskIdentifier
    let id = execution.id
    // Registration is dynamic and unique per request, including after bridge reload.
    // BGTaskScheduler has no unregister API; its retained handler owns neither us
    // nor the request. Late receipts can only fail closed, never restart work.
    let registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { [weak self, weak execution] task in
      MainActor.assumeIsolated {
        guard let self, let execution, self.executions[execution.id] === execution,
              execution.acceptingContinued,
              let continued = task as? BGContinuedProcessingTask else {
          task.setTaskCompleted(success: false); return
        }
        execution.continuedTask = continued
        continued.expirationHandler = { [weak self, weak execution] in
          DispatchQueue.main.async {
            guard let self, let execution, self.executions[execution.id] === execution else { return }
            self.expire(execution, reason: "continued_processing_expired_or_cancelled")
          }
        }
        // The agent's plan has no known total. Report real completed receipts,
        // never invented percentages or timer keepalives. The OS may end work
        // with indeterminate/minimal progress; only its live grant is authority.
        continued.progress.totalUnitCount = -1
        continued.progress.completedUnitCount = execution.completedSteps
        self.admitContinued(execution)
      }
    }
    guard registered else { useFallback(execution); return }

    let request = BGContinuedProcessingTaskRequest(identifier: identifier,
      title: execution.title, subtitle: "Completing your mobile computer request")
    request.strategy = .fail
    let deadline = DispatchWorkItem { [weak self, weak execution] in
      MainActor.assumeIsolated {
        guard let self, let execution, self.executions[execution.id] === execution,
              execution.acceptingContinued,
              !execution.submitted || execution.continuedTask == nil else { return }
        self.useFallback(execution)
      }
    }
    execution.admissionDeadline = deadline
    DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: deadline)

    // SDK27's completion captures delayed admission errors and may take arbitrary
    // time. Bound native admission without holding provider work; never queue it.
    let submission = DispatchWorkItem { [weak self] in
      let submitted: @Sendable (Error?) -> Void = { error in
        DispatchQueue.main.async {
          guard let self, let execution = self.executions[id], execution.taskIdentifier == identifier,
                execution.acceptingContinued else {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
            return
          }
          if error != nil { self.useFallback(execution); return }
          execution.submission = nil
          execution.submitted = true
          self.admitContinued(execution)
        }
      }
      // Resolve the fixed Objective-C entry point so SDK26 can build this
      // SDK27 path while retaining its delayed completion/error handling.
      let scheduler = BGTaskScheduler.shared
      let submitWithCompletion = NSSelectorFromString("submitTaskRequest:completionHandler:")
      if #available(iOS 27.0, *), scheduler.responds(to: submitWithCompletion) {
        let completion: @convention(block) (NSError?) -> Void = { submitted($0) }
        _ = scheduler.perform(submitWithCompletion, with: request, with: completion)
      } else {
        do { try BGTaskScheduler.shared.submit(request); submitted(nil) }
        catch { submitted(error) }
      }
    }
    execution.submission = submission
    DispatchQueue.global(qos: .userInitiated).async(execute: submission)
  }

  private func admitContinued(_ execution: Execution) {
    guard executions[execution.id] === execution, execution.acceptingContinued,
          execution.submitted, execution.continuedTask != nil else { return }
    execution.admissionDeadline?.cancel()
    execution.admissionDeadline = nil
    setMode(execution, "continued")
    endFallback(execution)
  }

  private func useFallback(_ execution: Execution) {
    execution.acceptingContinued = false
    execution.submission?.cancel()
    execution.submission = nil
    execution.admissionDeadline?.cancel()
    execution.admissionDeadline = nil
    BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: execution.taskIdentifier)
    execution.continuedTask?.expirationHandler = nil
    execution.continuedTask?.setTaskCompleted(success: false)
    execution.continuedTask = nil
    setMode(execution, execution.fallback == .invalid ? "foreground" : "limited")
    resolve(execution, result: .success(execution.mode!))
    if execution.mode == "foreground", UIApplication.shared.applicationState == .background {
      expire(execution, reason: "foreground_only")
    }
  }

  private func enteredBackground() {
    for execution in Array(executions.values) where execution.fallback == .invalid && execution.mode != "continued" {
      expire(execution, reason: "foreground_only")
    }
  }

  private func expireAll(reason: String) {
    for execution in Array(executions.values) { expire(execution, reason: reason) }
  }

  private func expire(_ execution: Execution, reason: String) {
    guard executions.removeValue(forKey: execution.id) === execution else { return }
    cleanup(execution, success: false)
    // The removed execution already denies native work. Publish its cause
    // before the ended-state event can replace it with a generic interruption.
    expired(execution.id, reason)
    changed(execution.id, "ended", false)
    resolve(execution, result: .failure(Failure.cancelled))
  }

  private func resolve(_ execution: Execution, result: Result<String, Error>) {
    let completion = execution.completion
    execution.completion = nil
    completion?(result)
  }

  private func endFallback(_ execution: Execution) {
    let identifier = execution.fallback
    execution.fallback = .invalid
    if identifier != .invalid { UIApplication.shared.endBackgroundTask(identifier) }
  }

  private func cleanup(_ execution: Execution, success: Bool) {
    execution.acceptingContinued = false
    execution.submission?.cancel()
    execution.submission = nil
    execution.admissionDeadline?.cancel()
    execution.admissionDeadline = nil
    BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: execution.taskIdentifier)
    if #available(iOS 26.0, *), let task = execution.continuedTask as? BGContinuedProcessingTask, success {
      task.progress.totalUnitCount = execution.completedSteps + 1
      task.progress.completedUnitCount = task.progress.totalUnitCount
    }
    execution.continuedTask?.expirationHandler = nil
    execution.continuedTask?.setTaskCompleted(success: success)
    execution.continuedTask = nil
    endFallback(execution)
  }
}
