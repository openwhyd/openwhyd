const childProcess = require('node:child_process');
const { findCommand } = require('./findCommand');

const gmPath = findCommand('gm');

exports.createCommand = function (input) {
  return magickCommand({ input: input });
};

var magickCommand = function (obj) {
  obj.inArgs = [];
  obj.outArgs = [];
  obj.cropResized = function (width, height) {
    return obj.resize(width, height).crop(width, height);
  };
  obj.resize = function (width, height) {
    const wh = width + 'x' + height;
    return obj.makeArgs(['-resize', wh]);
  };
  obj.crop = function (width, height) {
    const wh = width + 'x' + height;
    return obj.makeArgs(['-crop', wh]);
  };
  obj.makeArgs = function (inargs, outargs) {
    if (arguments.length == 1) {
      outargs = inargs;
      inargs = null;
    }
    if (inargs) {
      obj.inArgs = obj.inArgs.concat(inargs);
    }
    if (outargs) {
      obj.outArgs = obj.outArgs.concat(outargs);
    }
    return obj;
  };
  obj.write = function (out, callback) {
    obj.inArgs.push(obj.input);
    obj.outArgs.push(out);
    const args = obj.inArgs.concat(obj.outArgs);
    obj.__run('convert', args, callback);
  };
  obj.__run = function (cmd, args, callback) {
    args.unshift(cmd);
    const command = 'gm ' + args.join(' '); // for logs only
    console.log('running command: ' + command);
    // no shell: arguments must never be interpreted as commands
    childProcess.execFile(gmPath, args, function (error, stdout, stderr) {
      if (error) {
        const details = `${stderr || error.message || error}`
          .trim()
          .replace(/\s+/g, ' ');
        console.error(
          `[my.img] ERROR: command failed (code: ${error.code}): ${command} => ${details}`,
        );
      }
      callback(error);
    });
  };
  return obj;
};
