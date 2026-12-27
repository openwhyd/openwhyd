// @ts-check

const fs = require('node:fs');

const SYSTEM_DIRS = ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin'];

/**
 * Finds the absolute path of a command, without relying on the PATH env variable:
 * it could contain a directory in which an attacker is able to add an executable.
 * @param {string} name - e.g. "gm"
 * @param {string[]} dirs
 * @returns {string | undefined} undefined if the command is not installed
 */
exports.findCommand = (name, dirs = SYSTEM_DIRS) =>
  dirs.map((dir) => `${dir}/${name}`).find((path) => fs.existsSync(path));
