import Darwin

enum PTY {
    struct Spawned {
        let pid: pid_t
        let master: Int32
    }

    static func spawn(_ argv: [String], executable: String = "/bin/zsh") throws -> Spawned {
        var master: Int32 = -1
        var slave: Int32 = -1
        guard openpty(&master, &slave, nil, nil, nil) == 0 else { throw ServiceError(description: "openpty failed: \(errno)") }
        defer { close(slave) }
        _ = fcntl(slave, F_SETFD, FD_CLOEXEC)
        _ = fcntl(master, F_SETFD, FD_CLOEXEC)
        guard let name = ptsname(master) else { close(master); throw ServiceError(description: "ptsname failed") }

        var actions: posix_spawn_file_actions_t? = nil
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_addopen(&actions, 0, name, O_RDWR, 0)
        posix_spawn_file_actions_adddup2(&actions, 0, 1)
        posix_spawn_file_actions_adddup2(&actions, 0, 2)
        posix_spawn_file_actions_addclose(&actions, master)

        var attr: posix_spawnattr_t? = nil
        posix_spawnattr_init(&attr)
        defer { posix_spawnattr_destroy(&attr) }
        posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETSID))

        let args: [UnsafeMutablePointer<CChar>?] = argv.map { strdup($0) } + [nil]
        defer { args.forEach { free($0) } }
        var pid: pid_t = 0
        let rc = posix_spawn(&pid, executable, &actions, &attr, args, environ)
        guard rc == 0 else { close(master); throw ServiceError(description: "posix_spawn failed: \(rc)") }
        return Spawned(pid: pid, master: master)
    }
}
