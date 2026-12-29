import AppTrackingTransparency
import ExpoModulesCore
import StoreKit
import UIKit

private func attStatus(_ status: ATTrackingManager.AuthorizationStatus) -> String {
  switch status {
  case .authorized: return "authorized"
  case .denied: return "denied"
  case .restricted: return "restricted"
  case .notDetermined: return "notDetermined"
  @unknown default: return "restricted"
  }
}

public final class LeafReadAttributionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LeafReadAttribution")

    Function("status") {
      attStatus(ATTrackingManager.trackingAuthorizationStatus)
    }

    AsyncFunction("request") { (promise: Promise) in
      let current = ATTrackingManager.trackingAuthorizationStatus
      guard current == .notDetermined, UIApplication.shared.applicationState == .active else {
        promise.resolve(attStatus(current))
        return
      }
      ATTrackingManager.requestTrackingAuthorization { status in
        promise.resolve(attStatus(status))
      }
    }.runOnQueue(.main)

    // Apple handles the anonymous install postback without an AppsFlyer identifier.
    // Don't overwrite a later conversion value on every foreground transition.
    AsyncFunction("registerInstall") { (promise: Promise) in
      let registered = "leafread.skan.registered"
      if UserDefaults.standard.bool(forKey: registered) {
        promise.resolve(nil)
        return
      }
      SKAdNetwork.updatePostbackConversionValue(0) { error in
        if let error {
          promise.reject(error)
        } else {
          UserDefaults.standard.set(true, forKey: registered)
          promise.resolve(nil)
        }
      }
    }
  }
}
