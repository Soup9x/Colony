package main

import "github.com/kardianos/service"

func isWindowsService() bool { return !service.Interactive() }
