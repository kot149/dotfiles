{ pkgs, config, lib, isNixOS, nixglPackages, llmAgents, ... }:

{
  xdg.enable = true;
  xdg.mime.enable = true;

  # Non-NixOS: Nix-built Ghostty needs nixGL to use the host GPU drivers. On NixOS, disable targets.genericLinux or omit nixglPackages / nixGL.packages.
  targets.genericLinux = lib.mkIf (!isNixOS) {
    enable = true;
    nixGL.packages = nixglPackages;
    # Proprietary NVIDIA: set defaultWrapper = "nvidia"; and build with --impure.
  };

  programs.ghostty = {
    enable = true;
    package = if isNixOS then pkgs.ghostty else config.lib.nixGL.wrap pkgs.ghostty;
  };

  systemd.user.services.niri-session-restore = {
    Unit = {
      Description = "Save and restore Niri windows and workspaces";
      PartOf = [ "niri.service" ];
      After = [ "niri.service" ];
    };
    Service = {
      ExecStart = "${pkgs.python3}/bin/python3 %h/.config/niri/session.py";
      Restart = "on-failure";
      RestartSec = 3;
    };
    Install.WantedBy = [ "niri.service" ];
  };

  localAllowUnfree.packages = [
    "google-chrome"
    "vivaldi"
  ];

  home.packages = with pkgs; [
    google-chrome
    (vivaldi.override { proprietaryCodecs = true; })
    llmAgents.orca
    noctalia
    remmina
    wdisplays
    glib # for gsettings to read the extension schemas
  ];

  # RunCat: GNOME Shell extension showing a running cat on CPU usage. Symlinked into ~/.local/share so GNOME Shell can find it: the HM profile's share dir is not in XDG_DATA_DIRS, and enabled-extensions does not resolve store paths on GNOME 50 — only UUIDs looked up in XDG data dirs.
  xdg.dataFile."gnome-shell/extensions/runcat@kolesnikov.se".source =
    "${pkgs.gnomeExtensions.runcat}/share/gnome-shell/extensions/runcat@kolesnikov.se";
  dconf.settings."org/gnome/shell".enabled-extensions = [ "runcat@kolesnikov.se" ];

  i18n.inputMethod = {
    enable = true;
    type = "fcitx5";
    fcitx5 = {
      addons = with pkgs; [ fcitx5-mozc ];
      waylandFrontend = true;
      settings.globalOptions = {
        "Hotkey/TriggerKeys"."0" = "Control+space";
        "Hotkey/ActivateKeys"."0" = "Hangul";
        "Hotkey/DeactivateKeys"."0" = "Hanja";
      };
      settings.inputMethod = {
        GroupOrder."0" = "Default";
        "Groups/0" = {
          Name = "Default";
          "Default Layout" = "us";
          DefaultIM = "mozc";
        };
        "Groups/0/Items/0".Name = "keyboard-us";
        "Groups/0/Items/1".Name = "mozc";
      };
    };
  };

  # Leave the cache writable and let XDG autostart launch Fcitx only once.
  xdg.configFile."fcitx5".recursive = lib.mkIf isNixOS true;
  systemd.user.services.fcitx5-daemon.Install.WantedBy = lib.mkIf isNixOS (lib.mkForce [ ]);

  # GNOME starts its own ibus-daemon while fcitx5 is down, and ibus then owns
  # org.freedesktop.IBus, which starves fcitx5's IBus frontend and breaks mozc.
  # Drop ibus on every fcitx5 start so fcitx5 always claims the name.
  systemd.user.services.fcitx5-daemon.Service.ExecStartPre = [
    "-${pkgs.procps}/bin/pkill -x ibus-daemon"
  ];

  gtk.enable = true;

  programs.gnome-terminal.enable = true;

  programs.gnome-terminal.profile."b19a5eec-d2dc-43d7-b4e5-c4f8c183fd34" = {
    default = true;
    visibleName = "default";
    customCommand = "${pkgs.zsh}/bin/zsh";
    loginShell = true;
    font = "Inconsolata Nerd Font Mono 13";
  };

  dconf.settings = {
    "org/gnome/terminal/legacy/profiles:/:b19a5eec-d2dc-43d7-b4e5-c4f8c183fd34" = {
      default-size-columns = 120;
      default-size-rows = 30;
    };
  };
  
  nixpkgs.overlays = [
  (_final: prev: {
    mozc =
      if prev.mozc.version == "2.30.5544.102" then
        prev.mozc.overrideAttrs (old: {
          postPatch = (old.postPatch or "") + ''
            substituteInPlace src/gui/dictionary_tool/dictionary_tool.ui \
              --replace-fail "::mozc::gui::DictionaryContentTableWidget" \
                             "mozc::gui::DictionaryContentTableWidget"
          '';
        })
      else
        prev.mozc;
  })
];
}
