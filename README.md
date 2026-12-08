# Little Reel

A private, local home for your child's videos and photos: a timeline by month and age, highlights, favourites,
and highlight reels with transitions and music. Everything runs on your own computer. Nothing is uploaded.

## Install on Windows (one step)

Press the Start button, type **PowerShell**, open it, paste this line and press Enter:

    irm https://raw.githubusercontent.com/Tebbott/little-reel/main/get.ps1 | iex

It installs the free tools it needs (Node, Python, FFmpeg) if you do not have them, asks for your child's name,
birth date and media folders, and puts a **Little Reel** shortcut on your desktop. Say yes if Windows asks for
permission. Run the same line again any time to update; your settings are kept.

Prefer not to paste commands? Download **[Install Little Reel.cmd](https://github.com/Tebbott/little-reel/releases/latest/download/Install-Little-Reel.cmd)**
and double-click it. Windows may warn about a downloaded file: choose **More info > Run anyway**.

## Set up (Mac, not yet tested)

Install [Homebrew](https://brew.sh), then `brew install node python ffmpeg`. Download and unzip, then in Terminal,
inside the folder: `sh install.command` and later `sh start.command`. If Python refuses to install packages, make a
virtual environment first: `python3 -m venv .venv && .venv/bin/python install.py`.

## Your media

- **Videos:** one folder holding videos of your child (not subfolders). Original phone files work best, because
  they carry the date they were filmed. Videos sent through messaging apps usually do not, and show "date unsure".
- **Photos:** one folder of photos of your child.
- **Whole library (optional):** point it at your full camera roll (for example iCloud Photos) and it finds your
  child by face and **copies** matches into the folders above. It learns the face from your video folder, so start
  that folder with videos that are mostly of them. Matching is imperfect, especially with siblings: use the
  "Not ..." button on wrong photos, and check the copied videos.

Added new media? Run **update.bat**, then restart the app.

## Privacy

- Your videos, photos and face data stay on your computer. The app uploads nothing, uses no accounts, analytics or
  online AI, and answers only to your own computer unless you set up phone access.
- Face detection and recognition run locally. The internet is used only during install, to download the tools,
  face models and music.
- Anyone who can use your computer account can open the app: there is no password.
- Folders you choose that are synced by iCloud, OneDrive or Google Drive are still uploaded by those services,
  including copies the face finder puts in them.
- Never use `tailscale funnel` or port forwarding with this app: that would put it on the public internet.

## On your phone

Keep the computer on, install [Tailscale](https://tailscale.com) on both devices with the same account, and run:

    tailscale serve --bg --https=8443 http://127.0.0.1:8787

Then open the `https://...:8443` address it prints. Only your own devices can reach it. There is no password, so do
not expose the app to the internet any other way.

## Credits

Face detection and recognition: [OpenCV Zoo](https://github.com/opencv/opencv_zoo) (YuNet, SFace).
Optional music: Kevin MacLeod, [incompetech.com](https://incompetech.com), CC BY 4.0. Both are downloaded at setup.
