#!/usr/bin/env bash

/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
brew bundle

if [[ -d /Applications/noTunes.app && -d /Applications/Spotify.app ]]; then
  defaults write digital.twisted.noTunes replacement /Applications/Spotify.app
  osascript <<'EOF'
tell application "System Events"
  if not (exists login item "noTunes") then
    make login item at end with properties {path:"/Applications/noTunes.app", hidden:false}
  end if
end tell
EOF
  open -a noTunes
fi

pnpm add -g upm --config.minimumReleaseAge=0

# All shells, once. Same idea as Homebrew's /etc/paths.d/homebrew.
echo "$HOME/dotfiles/bin" | sudo tee /etc/paths.d/dotfiles >/dev/null
echo "$HOME/Library/pnpm/bin" | sudo tee /etc/paths.d/pnpm >/dev/null
echo "$HOME/.local/bin" | sudo tee /etc/paths.d/local >/dev/null

./.macos
./link-dropbox.sh
