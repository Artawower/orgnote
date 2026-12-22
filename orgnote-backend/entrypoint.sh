#!/bin/sh
set -e

sh mongo/migrate.sh
exec ./orgnote
