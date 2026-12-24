import AuthenticationServices
import Capacitor
import CryptoKit
import UIKit

/// The few things the page needs from iOS that no published plugin here covers.
/// Registered in WindowControlsAwareBridgeViewController.capacitorDidLoad(), and
/// reached from public/student/app.js as Capacitor.Plugins.WeRewardsNative. A
/// build without it (1.0.2 and older) simply has no such key, which is how the
/// page tells the two apart.
@objc(WeRewardsNativePlugin)
final class WeRewardsNativePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "WeRewardsNativePlugin"
    let jsName = "WeRewardsNative"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "signInWithApple", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pushEnvironment", returnType: CAPPluginReturnPromise)
    ]

    private var appleCall: CAPPluginCall?
    private var appleNonce = ""
    private var appleController: ASAuthorizationController?

    /// Apple's own sign-in sheet, which slides up over the app. Resolves with
    /// the identity token and the nonce the page hands to Supabase; Supabase
    /// checks one against the other, so a stolen token cannot be replayed.
    @objc func signInWithApple(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.appleCall == nil else {
                call.reject("Sign in is already open", "BUSY")
                return
            }
            let nonce = UUID().uuidString + UUID().uuidString
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.fullName, .email]
            // Apple gets the hash, Supabase gets the original.
            request.nonce = SHA256.hash(data: Data(nonce.utf8)).map { String(format: "%02x", $0) }.joined()

            self.appleCall = call
            self.appleNonce = nonce
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            self.appleController = controller
            controller.performRequests()
        }
    }

    /// WeRewards' own page in the Settings app. iOS shows its notification prompt
    /// once ever, so after a No this is the only way back to a Yes.
    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            var target = UIApplication.openSettingsURLString
            if #available(iOS 16.0, *) { target = UIApplication.openNotificationSettingsURLString }
            guard let url = URL(string: target) else {
                call.reject("No settings URL")
                return
            }
            UIApplication.shared.open(url) { opened in call.resolve(["opened": opened]) }
        }
    }

    /// Which of Apple's two push hosts this build's device token belongs to.
    /// Matches APS_ENVIRONMENT in the project's Debug and Release settings.
    @objc func pushEnvironment(_ call: CAPPluginCall) {
        #if DEBUG
        call.resolve(["sandbox": true])
        #else
        call.resolve(["sandbox": false])
        #endif
    }

    private func finishApple(_ body: (CAPPluginCall) -> Void) {
        if let call = appleCall { body(call) }
        appleCall = nil
        appleNonce = ""
        appleController = nil
    }
}

extension WeRewardsNativePlugin: ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        return bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }

    func authorizationController(controller: ASAuthorizationController,
                                 didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
              let data = credential.identityToken,
              let token = String(data: data, encoding: .utf8) else {
            finishApple { $0.reject("Apple returned no identity token", "NO_TOKEN") }
            return
        }
        // Apple shares the name the FIRST time someone signs in and never again.
        var name = ""
        if let parts = credential.fullName {
            name = PersonNameComponentsFormatter.localizedString(from: parts, style: .default)
        }
        let nonce = appleNonce
        finishApple { $0.resolve(["identityToken": token, "nonce": nonce, "fullName": name]) }
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        let canceled = (error as? ASAuthorizationError)?.code == .canceled
        finishApple { $0.reject(error.localizedDescription, canceled ? "CANCELED" : "FAILED") }
    }
}
