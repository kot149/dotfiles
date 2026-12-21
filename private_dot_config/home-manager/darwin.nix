{ config, pkgs, ... }:

{
  # Watches survive session ends only in a permanent daemon, so start one at login.
  launchd.agents.codebase-memory-mcp = {
    enable = true;
    config = {
      ProgramArguments = [ "${pkgs.codebase-memory-mcp}/bin/codebase-memory-mcp" "daemon" "start" ];
      RunAtLoad = true;
      AbandonProcessGroup = true;
      EnvironmentVariables.PATH = "${config.home.profileDirectory}/bin:/usr/bin:/bin:/usr/sbin:/sbin";
      StandardOutPath = "${config.home.homeDirectory}/Library/Logs/codebase-memory-mcp-daemon.log";
      StandardErrorPath = "${config.home.homeDirectory}/Library/Logs/codebase-memory-mcp-daemon.log";
    };
  };

  home.packages = with pkgs; [
    xcodes
    ghostty-bin
    goku
    maccy
    mos
  ];

  localAllowUnfree.packages = [
    "mos"
  ];
}
