# Little Reel

A private, local home for your child's videos and photos: a timeline by month and age, highlights, favourites,
and highlight reels with transitions and music. Everything runs on your own computer. Nothing is uploaded.

## Set up (Windows)

1. Install the three free tools. Open **Terminal** and run each line:

       winget install OpenJS.NodeJS.LTS
       winget install Python.Python.3.13
       winget install Gyan.FFmpeg

   Then close the window.
2. On this page press **Code > Download ZIP**, and unzip it somewhere permanent.
3. Double-click **install.bat** and answer the questions. You can drag folders onto the window.
4. Double-click **start.bat**.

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

## On your phone

Keep the computer on, install [Tailscale](https://tailscale.com) on both devices with the same account, and run:

    tailscale serve --bg --https=8443 http://127.0.0.1:8787

Then open the `https://...:8443` address it prints. Only your own devices can reach it. There is no password, so do
not expose the app to the internet any other way.

## Credits

Face detection and recognition: [OpenCV Zoo](https://github.com/opencv/opencv_zoo) (YuNet, SFace).
Optional music: Kevin MacLeod, [incompetech.com](https://incompetech.com), CC BY 4.0. Both are downloaded at setup.
