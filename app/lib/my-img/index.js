// @ts-check

const http = require('node:http');
const fs = require('node:fs');
const child_process = require('node:child_process');
const { findCommand } = require('./findCommand');

let USE_GRAPHICS_MAGICK = true; // previously process.env.WHYD_USE_GRAPHICS_MAGICK

// returns a version string from the command's stdout, or undefined if it could not be run
function getVersion(commandPath, arg) {
  if (!commandPath) return undefined;
  try {
    return child_process
      .execFileSync(commandPath, [arg])
      .toString()
      .split('\n')[0];
  } catch (e) {
    // let the function return undefined
  }
}

// detect graphicsmagick
const gmVersion = getVersion(findCommand('gm'), '-version');
if (gmVersion) {
  console.log('[my.img] detected', gmVersion);
} else {
  USE_GRAPHICS_MAGICK = false;
  const imVersion = getVersion(findCommand('convert'), '--version');
  if (imVersion) {
    console.log(
      '[my.img] detected',
      imVersion,
      '=> using it for image manipulation',
    );
  } else {
    console.error(
      '[my.img] ERROR: please install graphicsmagick or imagemagick for image manipulation.',
    );
  }
}

exports.get = function (imgUrl, imgOutput, endListener, errorListener) {
  imgUrl = new URL(imgUrl);
  http.get(
    { host: imgUrl.host, path: imgUrl.pathname, port: 80 },
    function (res) {
      let data = '';
      res.setEncoding('binary');
      res.on('data', function (chunk) {
        data += chunk;
      });
      res.on('end', function () {
        console.log('[my.img] done');
        fs.writeFile(imgOutput, data, 'binary', function (err) {
          if (err) {
            if (errorListener) errorListener(err);
            else console.error('[my.img]', err);
          } else if (endListener) endListener();
        });
      });
    },
  );
};

if (USE_GRAPHICS_MAGICK) {
  const gm = require('./node-magick');
  exports.makeThumb = function (
    imgPath,
    thumbOutput,
    width,
    height,
    endListener,
  ) {
    gm.createCommand(imgPath)
      .resize(width || '', height || '')
      .write(thumbOutput, function (error) {
        if (endListener) endListener(error);
      });
  };
} else {
  const convertPath = findCommand('convert');
  exports.makeThumb = function (
    imgPath,
    thumbOutput,
    width,
    height,
    endListener,
  ) {
    if (!width && !height) return;
    if (!convertPath) {
      const error = new Error('graphicsmagick or imagemagick is not installed');
      if (endListener) process.nextTick(endListener, error);
      return;
    }
    const geometry = height ? `${width || ''}x${height}` : `${width}`;
    // no shell: arguments must never be interpreted as commands
    child_process.execFile(
      convertPath,
      [imgPath, '-resize', geometry, thumbOutput],
      function (error, stdout, stderr) {
        if (error)
          console.error(
            `[my.img] ERROR: convert failed (code: ${error.code}): ${`${stderr || error.message}`.trim().replace(/\s+/g, ' ')}`,
          );
        else console.log('[my.img] exec convert => ', stdout, stderr);
        if (endListener) endListener(error, stdout, stderr);
      },
    );
  };
}
