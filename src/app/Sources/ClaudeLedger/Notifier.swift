import Foundation
import UserNotifications

enum Authorization: Equatable {
    case notDetermined
    case authorized
    case denied

    var settingsText: String {
        switch self {
        case .authorized: "On"
        case .denied: "Off in System Settings"
        case .notDetermined: "Not asked yet"
        }
    }
}

/// Shows local notifications; the live type talks to `UNUserNotificationCenter`, tests use a fake.
protocol NotificationPosting: Sendable {
    func authorization() async -> Authorization
    func requestAuthorization() async -> Bool
    /// Returns true when the system accepted the notification.
    func post(id: String, title: String, body: String) async -> Bool
}

/// Posts through the system notification center, which it only touches when a method is called.
struct SystemNotificationPoster: NotificationPosting {
    func authorization() async -> Authorization {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: .authorized
        case .denied: .denied
        default: .notDetermined
        }
    }

    func requestAuthorization() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false
    }

    func post(id: String, title: String, body: String) async -> Bool {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        let request = UNNotificationRequest(identifier: id, content: content, trigger: nil)
        do {
            try await UNUserNotificationCenter.current().add(request)
            return true
        } catch {
            logger.error("posting a notification failed: \(String(describing: error), privacy: .public)")
            return false
        }
    }
}

/// Keeps banners visible while the app is frontmost, which macOS otherwise suppresses.
final class NotificationPresenter: NSObject, UNUserNotificationCenterDelegate {
    static let presentationOptions: UNNotificationPresentationOptions = [.banner, .sound, .list]
    static let shared = NotificationPresenter()

    /// Makes this the notification center delegate; call once at app start, before any post.
    static func install() {
        UNUserNotificationCenter.current().delegate = shared
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        Self.presentationOptions
    }
}

struct PendingNotification: Decodable, Equatable {
    let id: Int
    let title: String
    let body: String
}

struct PendingNotifications: Decodable {
    let items: [PendingNotification]
}

enum NotificationSettings {
    static let url = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension")!
}
