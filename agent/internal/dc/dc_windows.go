//go:build windows

package dc

import "golang.org/x/sys/windows/registry"

// detect reads the product type: "LanmanNt" is a domain controller ("ServerNt" a member or
// standalone server, "WinNT" a workstation).
func detect() (bool, string) {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, `SYSTEM\CurrentControlSet\Control\ProductOptions`, registry.QUERY_VALUE)
	if err != nil {
		return false, ""
	}
	defer k.Close()
	v, _, err := k.GetStringValue("ProductType")
	if err == nil && v == "LanmanNt" {
		return true, "Windows domain controller (ProductType LanmanNt)"
	}
	return false, ""
}
