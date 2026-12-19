#!/usr/bin/env bash
set -euo pipefail

target="${1:?WASM target is required}"
shift

case "$target" in
web | nodejs) ;;
*)
	echo "build-wasm.sh: target '$target' is not supported: use web or nodejs, the targets with wasm-bindgen's reset function" >&2
	exit 2
	;;
esac

cd "$(dirname "$0")/.."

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

wasm-pack build --target "$target" "$@"

profile_dir="release"
out_dir="pkg"
optimize="true"
while (($# > 0)); do
	case "$1" in
	--) break ;;
	--dev) profile_dir="debug" ;;
	--release | --profiling) profile_dir="release" ;;
	--no-opt) optimize="false" ;;
	--out-dir | -d)
		out_dir="$2"
		shift
		;;
	--out-dir=*) out_dir="${1#--out-dir=}" ;;
	esac
	shift
done

wasm_pack_cache="${WASM_PACK_CACHE:-}"
if [[ -z "$wasm_pack_cache" ]]; then
	case "$(uname -s)" in
	Darwin) wasm_pack_cache="$HOME/Library/Caches/.wasm-pack" ;;
	*) wasm_pack_cache="${XDG_CACHE_HOME:-$HOME/.cache}/.wasm-pack" ;;
	esac
fi

tool_candidates() {
	command -v "$1" || true
	if [[ -d "$wasm_pack_cache" ]]; then
		find "$wasm_pack_cache" -type f -name "$1"
	fi
}

bindgen_version="$(awk '/^name = "wasm-bindgen"$/ { getline; gsub(/[^0-9.]/, ""); print; exit }' Cargo.lock)"
wasm_bindgen=""
while IFS= read -r candidate; do
	if [[ -n "$candidate" && "$("$candidate" --version 2>/dev/null)" == "wasm-bindgen $bindgen_version" ]]; then
		wasm_bindgen="$candidate"
		break
	fi
done < <(tool_candidates wasm-bindgen)
if [[ -z "$wasm_bindgen" ]]; then
	echo "build-wasm.sh: wasm-bindgen $bindgen_version not found on PATH or in $wasm_pack_cache" >&2
	exit 1
fi

"$wasm_bindgen" "target/wasm32-unknown-unknown/$profile_dir/orgnote_parser.wasm" \
	--target "$target" --out-dir "$out_dir" --experimental-reset-state-function
rm -f "$out_dir/.gitignore"

if [[ "$profile_dir" == "release" && "$optimize" == "true" ]]; then
	wasm_opt=""
	while IFS= read -r candidate; do
		if [[ -n "$candidate" && -z "$wasm_opt" ]]; then
			wasm_opt="$candidate"
		fi
	done < <(tool_candidates wasm-opt)
	if [[ -z "$wasm_opt" ]]; then
		echo "build-wasm.sh: wasm-opt not found on PATH or in $wasm_pack_cache" >&2
		exit 1
	fi
	module="$out_dir/orgnote_parser_bg.wasm"
	"$wasm_opt" "$module" -o "$module" -O
fi
