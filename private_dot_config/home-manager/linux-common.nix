{ lib, pkgs, isNixOS, ... }:

{
  fonts.fontconfig.enable = true;

  # Agent hooks run uv without Python downloads, and Go plugins use cgo.
  home.packages = lib.optionals isNixOS [ pkgs.python3 pkgs.gcc ];
}
