#!/usr/bin/env bash
set -euo pipefail

target="${1:?WASM target is required}"
shift

if [[ "$(uname -s)" == "Darwin" ]]; then
	sdk_root="$(xcrun --show-sdk-path)"
	export SDKROOT="$sdk_root"
	case "$(uname -m)" in
	arm64) linker_variable="CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER" ;;
	x86_64) linker_variable="CARGO_TARGET_X86_64_APPLE_DARWIN_LINKER" ;;
	*) linker_variable="" ;;
	esac
	if [[ -n "$linker_variable" ]]; then
		export "$linker_variable=$(xcrun -f clang)"
	fi
fi

exec wasm-pack build --target "$target" "$@"
