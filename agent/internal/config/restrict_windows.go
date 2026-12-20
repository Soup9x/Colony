package config

import (
	"fmt"

	"golang.org/x/sys/windows"
)

// restrict gives the file an access list of its own, not inherited from the folder: full
// control for SYSTEM (the service), Administrators and the user writing it, nobody else.
// File modes mean nothing on Windows, and a new file under ProgramData is otherwise readable
// by every user of the machine.
func restrict(path string) error {
	sddl := "D:PAI(A;;FA;;;SY)(A;;FA;;;BA)"
	if user, err := windows.GetCurrentProcessToken().GetTokenUser(); err == nil {
		sddl += fmt.Sprintf("(A;;FA;;;%s)", user.User.Sid.String())
	}
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		return err
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	return windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
		nil, nil, dacl, nil)
}
