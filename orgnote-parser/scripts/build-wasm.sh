#!/usr/bin/env bash
set -euo pipefail

BINARYEN_VERSION="132.0.0"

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

profile="release"
out_dir="pkg"
optimize="true"
cargo_args=()
while (($# > 0)); do
	case "$1" in
	--)
		shift
		cargo_args=("$@")
		break
		;;
	--dev) profile="dev" ;;
	--release | --profiling) profile="release" ;;
	--no-opt) optimize="false" ;;
	--no-pack) ;;
	--out-dir | -d)
		out_dir="$2"
		shift
		;;
	--out-dir=*) out_dir="${1#--out-dir=}" ;;
	*)
		echo "build-wasm.sh: unknown option '$1'" >&2
		exit 2
		;;
	esac
	shift
done

bindgen_version="$(awk '/^name = "wasm-bindgen"$/ { getline; gsub(/[^0-9.]/, ""); print; exit }' Cargo.lock)"
if [[ "$(wasm-bindgen --version 2>/dev/null)" != "wasm-bindgen $bindgen_version" ]]; then
	cargo install wasm-bindgen-cli --version "$bindgen_version" --locked
fi

profile_dir="release"
cargo_profile=(--release)
if [[ "$profile" == "dev" ]]; then
	profile_dir="debug"
	cargo_profile=()
fi

cargo build --lib --target wasm32-unknown-unknown ${cargo_profile[@]+"${cargo_profile[@]}"} ${cargo_args[@]+"${cargo_args[@]}"}

wasm-bindgen "target/wasm32-unknown-unknown/$profile_dir/orgnote_parser.wasm" \
	--target "$target" --out-dir "$out_dir" --experimental-reset-state-function

if [[ "$target" == "nodejs" ]]; then
	printf '{ "type": "commonjs" }\n' >"$out_dir/package.json"
fi

if [[ "$profile" == "release" && "$optimize" == "true" ]]; then
	module="$out_dir/orgnote_parser_bg.wasm"
	npx --yes --package "binaryen@$BINARYEN_VERSION" wasm-opt "$module" -o "$module" -O
fi
