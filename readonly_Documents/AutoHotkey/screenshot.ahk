#SingleInstance Force
#NoTrayIcon
#MaxThreadsPerHotkey 10
#Include *i lib\ImagePut\ImagePut.ahk

PrintScreen::Send "!{PrintScreen}"
$!PrintScreen::Send "#+s"

+F11::
+PrintScreen::{
	ScreenshotDir := "E:\Pictures\Screenshots"

	hwnd := WinExist("A")
	if !hwnd
		return
	SplitPath(WinGetProcessName(hwnd), &AppName)

	; DWMWA_EXTENDED_FRAME_BOUNDS includes the title bar but not the invisible resize border.
	rect := Buffer(16)
	if DllCall("dwmapi\DwmGetWindowAttribute", "Ptr", hwnd, "UInt", 9, "Ptr", rect, "UInt", rect.Size) = 0 {
		left := NumGet(rect, 0, "Int")
		top := NumGet(rect, 4, "Int")
		width := NumGet(rect, 8, "Int") - left
		height := NumGet(rect, 12, "Int") - top
	} else {
		WinGetPos(&left, &top, &width, &height, hwnd)
	}
	ScreenShot := ImagePutBuffer([left, top, width, height])

	; Create Output Dir
	OutputDir := ScreenshotDir "\" AppName
	DirCreate(OutputDir)

	; Determine Output filename
	OutputFilePath := OutputDir "\" "Screenshot_" FormatTime(, "yyyy-MMdd-HHmm")

	Count := 0
	If FileExist(OutputFilePath ".png"){
		Count++
		while FileExist(OutputFilePath "(" Count ")" ".png")
			Count++
		OutputFilePath := OutputFilePath "(" Count ")"
	}
	OutputFilePath := OutputFilePath ".png"

	; Send Notification
	; A_IconHidden := false
	; TraySetIcon(OutputFilePath)
	; TrayTip(OutputFilePath, "Screenshot has been saved.", 4 | 32)

	; Show Dialog
	w := A_ScreenWidth / 5
	h := A_ScreenHeight / 4
	ratio := Min(w / width, h / height)
	w := Round(width * ratio)
	h := Round(height * ratio)
	x := A_ScreenWidth - w - 20
	y := A_Screenheight - h - 100
	window := ImagePutWindow({image: ScreenShot, scale: ratio}, "ScreenShot has been saved.", [x, y])

	; Output
	ImagePutFile(ScreenShot, OutputFilePath)

	Sleep(500)
	WinClose(window)
}
