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
    func post(id: String, title: String, body: String) async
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

    func post(id: String, title: String, body: String) async {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        let request = UNNotificationRequest(identifier: id, content: content, trigger: nil)
        do {
            try await UNUserNotificationCenter.current().add(request)
        } catch {
            logger.error("posting a notification failed: \(String(describing: error), privacy: .public)")
        }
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
