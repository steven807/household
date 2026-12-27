"use strict";
(() => {
  // node_modules/qrcode-generator/dist/qrcode.mjs
  var qrcode = function(typeNumber, errorCorrectionLevel) {
    const PAD0 = 236;
    const PAD1 = 17;
    let _typeNumber = typeNumber;
    const _errorCorrectionLevel = QRErrorCorrectionLevel[errorCorrectionLevel];
    let _modules = null;
    let _moduleCount = 0;
    let _dataCache = null;
    const _dataList = [];
    const _this = {};
    const makeImpl = function(test, maskPattern) {
      _moduleCount = _typeNumber * 4 + 17;
      _modules = (function(moduleCount) {
        const modules = new Array(moduleCount);
        for (let row = 0; row < moduleCount; row += 1) {
          modules[row] = new Array(moduleCount);
          for (let col = 0; col < moduleCount; col += 1) {
            modules[row][col] = null;
          }
        }
        return modules;
      })(_moduleCount);
      setupPositionProbePattern(0, 0);
      setupPositionProbePattern(_moduleCount - 7, 0);
      setupPositionProbePattern(0, _moduleCount - 7);
      setupPositionAdjustPattern();
      setupTimingPattern();
      setupTypeInfo(test, maskPattern);
      if (_typeNumber >= 7) {
        setupTypeNumber(test);
      }
      if (_dataCache == null) {
        _dataCache = createData(_typeNumber, _errorCorrectionLevel, _dataList);
      }
      mapData(_dataCache, maskPattern);
    };
    const setupPositionProbePattern = function(row, col) {
      for (let r = -1; r <= 7; r += 1) {
        if (row + r <= -1 || _moduleCount <= row + r) continue;
        for (let c = -1; c <= 7; c += 1) {
          if (col + c <= -1 || _moduleCount <= col + c) continue;
          if (0 <= r && r <= 6 && (c == 0 || c == 6) || 0 <= c && c <= 6 && (r == 0 || r == 6) || 2 <= r && r <= 4 && 2 <= c && c <= 4) {
            _modules[row + r][col + c] = true;
          } else {
            _modules[row + r][col + c] = false;
          }
        }
      }
    };
    const getBestMaskPattern = function() {
      let minLostPoint = 0;
      let pattern = 0;
      for (let i = 0; i < 8; i += 1) {
        makeImpl(true, i);
        const lostPoint = QRUtil.getLostPoint(_this);
        if (i == 0 || minLostPoint > lostPoint) {
          minLostPoint = lostPoint;
          pattern = i;
        }
      }
      return pattern;
    };
    const setupTimingPattern = function() {
      for (let r = 8; r < _moduleCount - 8; r += 1) {
        if (_modules[r][6] != null) {
          continue;
        }
        _modules[r][6] = r % 2 == 0;
      }
      for (let c = 8; c < _moduleCount - 8; c += 1) {
        if (_modules[6][c] != null) {
          continue;
        }
        _modules[6][c] = c % 2 == 0;
      }
    };
    const setupPositionAdjustPattern = function() {
      const pos = QRUtil.getPatternPosition(_typeNumber);
      for (let i = 0; i < pos.length; i += 1) {
        for (let j = 0; j < pos.length; j += 1) {
          const row = pos[i];
          const col = pos[j];
          if (_modules[row][col] != null) {
            continue;
          }
          for (let r = -2; r <= 2; r += 1) {
            for (let c = -2; c <= 2; c += 1) {
              if (r == -2 || r == 2 || c == -2 || c == 2 || r == 0 && c == 0) {
                _modules[row + r][col + c] = true;
              } else {
                _modules[row + r][col + c] = false;
              }
            }
          }
        }
      }
    };
    const setupTypeNumber = function(test) {
      const bits = QRUtil.getBCHTypeNumber(_typeNumber);
      for (let i = 0; i < 18; i += 1) {
        const mod = !test && (bits >> i & 1) == 1;
        _modules[Math.floor(i / 3)][i % 3 + _moduleCount - 8 - 3] = mod;
      }
      for (let i = 0; i < 18; i += 1) {
        const mod = !test && (bits >> i & 1) == 1;
        _modules[i % 3 + _moduleCount - 8 - 3][Math.floor(i / 3)] = mod;
      }
    };
    const setupTypeInfo = function(test, maskPattern) {
      const data = _errorCorrectionLevel << 3 | maskPattern;
      const bits = QRUtil.getBCHTypeInfo(data);
      for (let i = 0; i < 15; i += 1) {
        const mod = !test && (bits >> i & 1) == 1;
        if (i < 6) {
          _modules[i][8] = mod;
        } else if (i < 8) {
          _modules[i + 1][8] = mod;
        } else {
          _modules[_moduleCount - 15 + i][8] = mod;
        }
      }
      for (let i = 0; i < 15; i += 1) {
        const mod = !test && (bits >> i & 1) == 1;
        if (i < 8) {
          _modules[8][_moduleCount - i - 1] = mod;
        } else if (i < 9) {
          _modules[8][15 - i - 1 + 1] = mod;
        } else {
          _modules[8][15 - i - 1] = mod;
        }
      }
      _modules[_moduleCount - 8][8] = !test;
    };
    const mapData = function(data, maskPattern) {
      let inc = -1;
      let row = _moduleCount - 1;
      let bitIndex = 7;
      let byteIndex = 0;
      const maskFunc = QRUtil.getMaskFunction(maskPattern);
      for (let col = _moduleCount - 1; col > 0; col -= 2) {
        if (col == 6) col -= 1;
        while (true) {
          for (let c = 0; c < 2; c += 1) {
            if (_modules[row][col - c] == null) {
              let dark = false;
              if (byteIndex < data.length) {
                dark = (data[byteIndex] >>> bitIndex & 1) == 1;
              }
              const mask = maskFunc(row, col - c);
              if (mask) {
                dark = !dark;
              }
              _modules[row][col - c] = dark;
              bitIndex -= 1;
              if (bitIndex == -1) {
                byteIndex += 1;
                bitIndex = 7;
              }
            }
          }
          row += inc;
          if (row < 0 || _moduleCount <= row) {
            row -= inc;
            inc = -inc;
            break;
          }
        }
      }
    };
    const createBytes = function(buffer, rsBlocks) {
      let offset = 0;
      let maxDcCount = 0;
      let maxEcCount = 0;
      const dcdata = new Array(rsBlocks.length);
      const ecdata = new Array(rsBlocks.length);
      for (let r = 0; r < rsBlocks.length; r += 1) {
        const dcCount = rsBlocks[r].dataCount;
        const ecCount = rsBlocks[r].totalCount - dcCount;
        maxDcCount = Math.max(maxDcCount, dcCount);
        maxEcCount = Math.max(maxEcCount, ecCount);
        dcdata[r] = new Array(dcCount);
        for (let i = 0; i < dcdata[r].length; i += 1) {
          dcdata[r][i] = 255 & buffer.getBuffer()[i + offset];
        }
        offset += dcCount;
        const rsPoly = QRUtil.getErrorCorrectPolynomial(ecCount);
        const rawPoly = qrPolynomial(dcdata[r], rsPoly.getLength() - 1);
        const modPoly = rawPoly.mod(rsPoly);
        ecdata[r] = new Array(rsPoly.getLength() - 1);
        for (let i = 0; i < ecdata[r].length; i += 1) {
          const modIndex = i + modPoly.getLength() - ecdata[r].length;
          ecdata[r][i] = modIndex >= 0 ? modPoly.getAt(modIndex) : 0;
        }
      }
      let totalCodeCount = 0;
      for (let i = 0; i < rsBlocks.length; i += 1) {
        totalCodeCount += rsBlocks[i].totalCount;
      }
      const data = new Array(totalCodeCount);
      let index = 0;
      for (let i = 0; i < maxDcCount; i += 1) {
        for (let r = 0; r < rsBlocks.length; r += 1) {
          if (i < dcdata[r].length) {
            data[index] = dcdata[r][i];
            index += 1;
          }
        }
      }
      for (let i = 0; i < maxEcCount; i += 1) {
        for (let r = 0; r < rsBlocks.length; r += 1) {
          if (i < ecdata[r].length) {
            data[index] = ecdata[r][i];
            index += 1;
          }
        }
      }
      return data;
    };
    const createData = function(typeNumber2, errorCorrectionLevel2, dataList) {
      const rsBlocks = QRRSBlock.getRSBlocks(typeNumber2, errorCorrectionLevel2);
      const buffer = qrBitBuffer();
      for (let i = 0; i < dataList.length; i += 1) {
        const data = dataList[i];
        buffer.put(data.getMode(), 4);
        buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber2));
        data.write(buffer);
      }
      let totalDataCount = 0;
      for (let i = 0; i < rsBlocks.length; i += 1) {
        totalDataCount += rsBlocks[i].dataCount;
      }
      if (buffer.getLengthInBits() > totalDataCount * 8) {
        throw "code length overflow. (" + buffer.getLengthInBits() + ">" + totalDataCount * 8 + ")";
      }
      if (buffer.getLengthInBits() + 4 <= totalDataCount * 8) {
        buffer.put(0, 4);
      }
      while (buffer.getLengthInBits() % 8 != 0) {
        buffer.putBit(false);
      }
      while (true) {
        if (buffer.getLengthInBits() >= totalDataCount * 8) {
          break;
        }
        buffer.put(PAD0, 8);
        if (buffer.getLengthInBits() >= totalDataCount * 8) {
          break;
        }
        buffer.put(PAD1, 8);
      }
      return createBytes(buffer, rsBlocks);
    };
    _this.addData = function(data, mode) {
      mode = mode || "Byte";
      let newData = null;
      switch (mode) {
        case "Numeric":
          newData = qrNumber(data);
          break;
        case "Alphanumeric":
          newData = qrAlphaNum(data);
          break;
        case "Byte":
          newData = qr8BitByte(data);
          break;
        case "Kanji":
          newData = qrKanji(data);
          break;
        default:
          throw "mode:" + mode;
      }
      _dataList.push(newData);
      _dataCache = null;
    };
    _this.isDark = function(row, col) {
      if (row < 0 || _moduleCount <= row || col < 0 || _moduleCount <= col) {
        throw row + "," + col;
      }
      return _modules[row][col];
    };
    _this.getModuleCount = function() {
      return _moduleCount;
    };
    _this.make = function() {
      if (_typeNumber < 1) {
        let typeNumber2 = 1;
        for (; typeNumber2 < 40; typeNumber2++) {
          const rsBlocks = QRRSBlock.getRSBlocks(typeNumber2, _errorCorrectionLevel);
          const buffer = qrBitBuffer();
          for (let i = 0; i < _dataList.length; i++) {
            const data = _dataList[i];
            buffer.put(data.getMode(), 4);
            buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber2));
            data.write(buffer);
          }
          let totalDataCount = 0;
          for (let i = 0; i < rsBlocks.length; i++) {
            totalDataCount += rsBlocks[i].dataCount;
          }
          if (buffer.getLengthInBits() <= totalDataCount * 8) {
            break;
          }
        }
        _typeNumber = typeNumber2;
      }
      makeImpl(false, getBestMaskPattern());
    };
    _this.createTableTag = function(cellSize, margin) {
      cellSize = cellSize || 2;
      margin = typeof margin == "undefined" ? cellSize * 4 : margin;
      let qrHtml = "";
      qrHtml += '<table style="';
      qrHtml += " border-width: 0px; border-style: none;";
      qrHtml += " border-collapse: collapse;";
      qrHtml += " padding: 0px; margin: " + margin + "px;";
      qrHtml += '">';
      qrHtml += "<tbody>";
      for (let r = 0; r < _this.getModuleCount(); r += 1) {
        qrHtml += "<tr>";
        for (let c = 0; c < _this.getModuleCount(); c += 1) {
          qrHtml += '<td style="';
          qrHtml += " border-width: 0px; border-style: none;";
          qrHtml += " border-collapse: collapse;";
          qrHtml += " padding: 0px; margin: 0px;";
          qrHtml += " width: " + cellSize + "px;";
          qrHtml += " height: " + cellSize + "px;";
          qrHtml += " background-color: ";
          qrHtml += _this.isDark(r, c) ? "#000000" : "#ffffff";
          qrHtml += ";";
          qrHtml += '"/>';
        }
        qrHtml += "</tr>";
      }
      qrHtml += "</tbody>";
      qrHtml += "</table>";
      return qrHtml;
    };
    _this.createSvgTag = function(cellSize, margin, alt, title) {
      let opts = {};
      if (typeof arguments[0] == "object") {
        opts = arguments[0];
        cellSize = opts.cellSize;
        margin = opts.margin;
        alt = opts.alt;
        title = opts.title;
      }
      cellSize = cellSize || 2;
      margin = typeof margin == "undefined" ? cellSize * 4 : margin;
      alt = typeof alt === "string" ? { text: alt } : alt || {};
      alt.text = alt.text || null;
      alt.id = alt.text ? alt.id || "qrcode-description" : null;
      title = typeof title === "string" ? { text: title } : title || {};
      title.text = title.text || null;
      title.id = title.text ? title.id || "qrcode-title" : null;
      const size = _this.getModuleCount() * cellSize + margin * 2;
      let c, mc, r, mr, qrSvg = "", rect;
      rect = "l" + cellSize + ",0 0," + cellSize + " -" + cellSize + ",0 0,-" + cellSize + "z ";
      qrSvg += '<svg version="1.1" xmlns="http://www.w3.org/2000/svg"';
      qrSvg += !opts.scalable ? ' width="' + size + 'px" height="' + size + 'px"' : "";
      qrSvg += ' viewBox="0 0 ' + size + " " + size + '" ';
      qrSvg += ' preserveAspectRatio="xMinYMin meet"';
      qrSvg += title.text || alt.text ? ' role="img" aria-labelledby="' + escapeXml([title.id, alt.id].join(" ").trim()) + '"' : "";
      qrSvg += ">";
      qrSvg += title.text ? '<title id="' + escapeXml(title.id) + '">' + escapeXml(title.text) + "</title>" : "";
      qrSvg += alt.text ? '<description id="' + escapeXml(alt.id) + '">' + escapeXml(alt.text) + "</description>" : "";
      qrSvg += '<rect width="100%" height="100%" fill="white" cx="0" cy="0"/>';
      qrSvg += '<path d="';
      for (r = 0; r < _this.getModuleCount(); r += 1) {
        mr = r * cellSize + margin;
        for (c = 0; c < _this.getModuleCount(); c += 1) {
          if (_this.isDark(r, c)) {
            mc = c * cellSize + margin;
            qrSvg += "M" + mc + "," + mr + rect;
          }
        }
      }
      qrSvg += '" stroke="transparent" fill="black"/>';
      qrSvg += "</svg>";
      return qrSvg;
    };
    _this.createDataURL = function(cellSize, margin) {
      cellSize = cellSize || 2;
      margin = typeof margin == "undefined" ? cellSize * 4 : margin;
      const size = _this.getModuleCount() * cellSize + margin * 2;
      const min = margin;
      const max = size - margin;
      return createDataURL(size, size, function(x, y) {
        if (min <= x && x < max && min <= y && y < max) {
          const c = Math.floor((x - min) / cellSize);
          const r = Math.floor((y - min) / cellSize);
          return _this.isDark(r, c) ? 0 : 1;
        } else {
          return 1;
        }
      });
    };
    _this.createImgTag = function(cellSize, margin, alt) {
      cellSize = cellSize || 2;
      margin = typeof margin == "undefined" ? cellSize * 4 : margin;
      const size = _this.getModuleCount() * cellSize + margin * 2;
      let img = "";
      img += "<img";
      img += ' src="';
      img += _this.createDataURL(cellSize, margin);
      img += '"';
      img += ' width="';
      img += size;
      img += '"';
      img += ' height="';
      img += size;
      img += '"';
      if (alt) {
        img += ' alt="';
        img += escapeXml(alt);
        img += '"';
      }
      img += "/>";
      return img;
    };
    const escapeXml = function(s) {
      let escaped = "";
      for (let i = 0; i < s.length; i += 1) {
        const c = s.charAt(i);
        switch (c) {
          case "<":
            escaped += "&lt;";
            break;
          case ">":
            escaped += "&gt;";
            break;
          case "&":
            escaped += "&amp;";
            break;
          case '"':
            escaped += "&quot;";
            break;
          default:
            escaped += c;
            break;
        }
      }
      return escaped;
    };
    const _createHalfASCII = function(margin) {
      const cellSize = 1;
      margin = typeof margin == "undefined" ? cellSize * 2 : margin;
      const size = _this.getModuleCount() * cellSize + margin * 2;
      const min = margin;
      const max = size - margin;
      let y, x, r1, r2, p;
      const blocks = {
        "\u2588\u2588": "\u2588",
        "\u2588 ": "\u2580",
        " \u2588": "\u2584",
        "  ": " "
      };
      const blocksLastLineNoMargin = {
        "\u2588\u2588": "\u2580",
        "\u2588 ": "\u2580",
        " \u2588": " ",
        "  ": " "
      };
      let ascii = "";
      for (y = 0; y < size; y += 2) {
        r1 = Math.floor((y - min) / cellSize);
        r2 = Math.floor((y + 1 - min) / cellSize);
        for (x = 0; x < size; x += 1) {
          p = "\u2588";
          if (min <= x && x < max && min <= y && y < max && _this.isDark(r1, Math.floor((x - min) / cellSize))) {
            p = " ";
          }
          if (min <= x && x < max && min <= y + 1 && y + 1 < max && _this.isDark(r2, Math.floor((x - min) / cellSize))) {
            p += " ";
          } else {
            p += "\u2588";
          }
          ascii += margin < 1 && y + 1 >= max ? blocksLastLineNoMargin[p] : blocks[p];
        }
        ascii += "\n";
      }
      if (size % 2 && margin > 0) {
        return ascii.substring(0, ascii.length - size - 1) + Array(size + 1).join("\u2580");
      }
      return ascii.substring(0, ascii.length - 1);
    };
    _this.createASCII = function(cellSize, margin) {
      cellSize = cellSize || 1;
      if (cellSize < 2) {
        return _createHalfASCII(margin);
      }
      cellSize -= 1;
      margin = typeof margin == "undefined" ? cellSize * 2 : margin;
      const size = _this.getModuleCount() * cellSize + margin * 2;
      const min = margin;
      const max = size - margin;
      let y, x, r, p;
      const white = Array(cellSize + 1).join("\u2588\u2588");
      const black = Array(cellSize + 1).join("  ");
      let ascii = "";
      let line = "";
      for (y = 0; y < size; y += 1) {
        r = Math.floor((y - min) / cellSize);
        line = "";
        for (x = 0; x < size; x += 1) {
          p = 1;
          if (min <= x && x < max && min <= y && y < max && _this.isDark(r, Math.floor((x - min) / cellSize))) {
            p = 0;
          }
          line += p ? white : black;
        }
        for (r = 0; r < cellSize; r += 1) {
          ascii += line + "\n";
        }
      }
      return ascii.substring(0, ascii.length - 1);
    };
    _this.renderTo2dContext = function(context, cellSize) {
      cellSize = cellSize || 2;
      const length = _this.getModuleCount();
      for (let row = 0; row < length; row++) {
        for (let col = 0; col < length; col++) {
          context.fillStyle = _this.isDark(row, col) ? "black" : "white";
          context.fillRect(col * cellSize, row * cellSize, cellSize, cellSize);
        }
      }
    };
    return _this;
  };
  qrcode.stringToBytes = function(s) {
    const bytes = [];
    for (let i = 0; i < s.length; i += 1) {
      const c = s.charCodeAt(i);
      bytes.push(c & 255);
    }
    return bytes;
  };
  qrcode.createStringToBytes = function(unicodeData, numChars) {
    const unicodeMap = (function() {
      const bin = base64DecodeInputStream(unicodeData);
      const read = function() {
        const b = bin.read();
        if (b == -1) throw "eof";
        return b;
      };
      let count = 0;
      const unicodeMap2 = {};
      while (true) {
        const b0 = bin.read();
        if (b0 == -1) break;
        const b1 = read();
        const b2 = read();
        const b3 = read();
        const k = String.fromCharCode(b0 << 8 | b1);
        const v = b2 << 8 | b3;
        unicodeMap2[k] = v;
        count += 1;
      }
      if (count != numChars) {
        throw count + " != " + numChars;
      }
      return unicodeMap2;
    })();
    const unknownChar = "?".charCodeAt(0);
    return function(s) {
      const bytes = [];
      for (let i = 0; i < s.length; i += 1) {
        const c = s.charCodeAt(i);
        if (c < 128) {
          bytes.push(c);
        } else {
          const b = unicodeMap[s.charAt(i)];
          if (typeof b == "number") {
            if ((b & 255) == b) {
              bytes.push(b);
            } else {
              bytes.push(b >>> 8);
              bytes.push(b & 255);
            }
          } else {
            bytes.push(unknownChar);
          }
        }
      }
      return bytes;
    };
  };
  var QRMode = {
    MODE_NUMBER: 1 << 0,
    MODE_ALPHA_NUM: 1 << 1,
    MODE_8BIT_BYTE: 1 << 2,
    MODE_KANJI: 1 << 3
  };
  var QRErrorCorrectionLevel = {
    L: 1,
    M: 0,
    Q: 3,
    H: 2
  };
  var QRMaskPattern = {
    PATTERN000: 0,
    PATTERN001: 1,
    PATTERN010: 2,
    PATTERN011: 3,
    PATTERN100: 4,
    PATTERN101: 5,
    PATTERN110: 6,
    PATTERN111: 7
  };
  var QRUtil = (function() {
    const PATTERN_POSITION_TABLE = [
      [],
      [6, 18],
      [6, 22],
      [6, 26],
      [6, 30],
      [6, 34],
      [6, 22, 38],
      [6, 24, 42],
      [6, 26, 46],
      [6, 28, 50],
      [6, 30, 54],
      [6, 32, 58],
      [6, 34, 62],
      [6, 26, 46, 66],
      [6, 26, 48, 70],
      [6, 26, 50, 74],
      [6, 30, 54, 78],
      [6, 30, 56, 82],
      [6, 30, 58, 86],
      [6, 34, 62, 90],
      [6, 28, 50, 72, 94],
      [6, 26, 50, 74, 98],
      [6, 30, 54, 78, 102],
      [6, 28, 54, 80, 106],
      [6, 32, 58, 84, 110],
      [6, 30, 58, 86, 114],
      [6, 34, 62, 90, 118],
      [6, 26, 50, 74, 98, 122],
      [6, 30, 54, 78, 102, 126],
      [6, 26, 52, 78, 104, 130],
      [6, 30, 56, 82, 108, 134],
      [6, 34, 60, 86, 112, 138],
      [6, 30, 58, 86, 114, 142],
      [6, 34, 62, 90, 118, 146],
      [6, 30, 54, 78, 102, 126, 150],
      [6, 24, 50, 76, 102, 128, 154],
      [6, 28, 54, 80, 106, 132, 158],
      [6, 32, 58, 84, 110, 136, 162],
      [6, 26, 54, 82, 110, 138, 166],
      [6, 30, 58, 86, 114, 142, 170]
    ];
    const G15 = 1 << 10 | 1 << 8 | 1 << 5 | 1 << 4 | 1 << 2 | 1 << 1 | 1 << 0;
    const G18 = 1 << 12 | 1 << 11 | 1 << 10 | 1 << 9 | 1 << 8 | 1 << 5 | 1 << 2 | 1 << 0;
    const G15_MASK = 1 << 14 | 1 << 12 | 1 << 10 | 1 << 4 | 1 << 1;
    const _this = {};
    const getBCHDigit = function(data) {
      let digit = 0;
      while (data != 0) {
        digit += 1;
        data >>>= 1;
      }
      return digit;
    };
    _this.getBCHTypeInfo = function(data) {
      let d = data << 10;
      while (getBCHDigit(d) - getBCHDigit(G15) >= 0) {
        d ^= G15 << getBCHDigit(d) - getBCHDigit(G15);
      }
      return (data << 10 | d) ^ G15_MASK;
    };
    _this.getBCHTypeNumber = function(data) {
      let d = data << 12;
      while (getBCHDigit(d) - getBCHDigit(G18) >= 0) {
        d ^= G18 << getBCHDigit(d) - getBCHDigit(G18);
      }
      return data << 12 | d;
    };
    _this.getPatternPosition = function(typeNumber) {
      return PATTERN_POSITION_TABLE[typeNumber - 1];
    };
    _this.getMaskFunction = function(maskPattern) {
      switch (maskPattern) {
        case QRMaskPattern.PATTERN000:
          return function(i, j) {
            return (i + j) % 2 == 0;
          };
        case QRMaskPattern.PATTERN001:
          return function(i, j) {
            return i % 2 == 0;
          };
        case QRMaskPattern.PATTERN010:
          return function(i, j) {
            return j % 3 == 0;
          };
        case QRMaskPattern.PATTERN011:
          return function(i, j) {
            return (i + j) % 3 == 0;
          };
        case QRMaskPattern.PATTERN100:
          return function(i, j) {
            return (Math.floor(i / 2) + Math.floor(j / 3)) % 2 == 0;
          };
        case QRMaskPattern.PATTERN101:
          return function(i, j) {
            return i * j % 2 + i * j % 3 == 0;
          };
        case QRMaskPattern.PATTERN110:
          return function(i, j) {
            return (i * j % 2 + i * j % 3) % 2 == 0;
          };
        case QRMaskPattern.PATTERN111:
          return function(i, j) {
            return (i * j % 3 + (i + j) % 2) % 2 == 0;
          };
        default:
          throw "bad maskPattern:" + maskPattern;
      }
    };
    _this.getErrorCorrectPolynomial = function(errorCorrectLength) {
      let a = qrPolynomial([1], 0);
      for (let i = 0; i < errorCorrectLength; i += 1) {
        a = a.multiply(qrPolynomial([1, QRMath.gexp(i)], 0));
      }
      return a;
    };
    _this.getLengthInBits = function(mode, type) {
      if (1 <= type && type < 10) {
        switch (mode) {
          case QRMode.MODE_NUMBER:
            return 10;
          case QRMode.MODE_ALPHA_NUM:
            return 9;
          case QRMode.MODE_8BIT_BYTE:
            return 8;
          case QRMode.MODE_KANJI:
            return 8;
          default:
            throw "mode:" + mode;
        }
      } else if (type < 27) {
        switch (mode) {
          case QRMode.MODE_NUMBER:
            return 12;
          case QRMode.MODE_ALPHA_NUM:
            return 11;
          case QRMode.MODE_8BIT_BYTE:
            return 16;
          case QRMode.MODE_KANJI:
            return 10;
          default:
            throw "mode:" + mode;
        }
      } else if (type < 41) {
        switch (mode) {
          case QRMode.MODE_NUMBER:
            return 14;
          case QRMode.MODE_ALPHA_NUM:
            return 13;
          case QRMode.MODE_8BIT_BYTE:
            return 16;
          case QRMode.MODE_KANJI:
            return 12;
          default:
            throw "mode:" + mode;
        }
      } else {
        throw "type:" + type;
      }
    };
    _this.getLostPoint = function(qrcode2) {
      const moduleCount = qrcode2.getModuleCount();
      let lostPoint = 0;
      for (let row = 0; row < moduleCount; row += 1) {
        for (let col = 0; col < moduleCount; col += 1) {
          let sameCount = 0;
          const dark = qrcode2.isDark(row, col);
          for (let r = -1; r <= 1; r += 1) {
            if (row + r < 0 || moduleCount <= row + r) {
              continue;
            }
            for (let c = -1; c <= 1; c += 1) {
              if (col + c < 0 || moduleCount <= col + c) {
                continue;
              }
              if (r == 0 && c == 0) {
                continue;
              }
              if (dark == qrcode2.isDark(row + r, col + c)) {
                sameCount += 1;
              }
            }
          }
          if (sameCount > 5) {
            lostPoint += 3 + sameCount - 5;
          }
        }
      }
      ;
      for (let row = 0; row < moduleCount - 1; row += 1) {
        for (let col = 0; col < moduleCount - 1; col += 1) {
          let count = 0;
          if (qrcode2.isDark(row, col)) count += 1;
          if (qrcode2.isDark(row + 1, col)) count += 1;
          if (qrcode2.isDark(row, col + 1)) count += 1;
          if (qrcode2.isDark(row + 1, col + 1)) count += 1;
          if (count == 0 || count == 4) {
            lostPoint += 3;
          }
        }
      }
      for (let row = 0; row < moduleCount; row += 1) {
        for (let col = 0; col < moduleCount - 6; col += 1) {
          if (qrcode2.isDark(row, col) && !qrcode2.isDark(row, col + 1) && qrcode2.isDark(row, col + 2) && qrcode2.isDark(row, col + 3) && qrcode2.isDark(row, col + 4) && !qrcode2.isDark(row, col + 5) && qrcode2.isDark(row, col + 6)) {
            lostPoint += 40;
          }
        }
      }
      for (let col = 0; col < moduleCount; col += 1) {
        for (let row = 0; row < moduleCount - 6; row += 1) {
          if (qrcode2.isDark(row, col) && !qrcode2.isDark(row + 1, col) && qrcode2.isDark(row + 2, col) && qrcode2.isDark(row + 3, col) && qrcode2.isDark(row + 4, col) && !qrcode2.isDark(row + 5, col) && qrcode2.isDark(row + 6, col)) {
            lostPoint += 40;
          }
        }
      }
      let darkCount = 0;
      for (let col = 0; col < moduleCount; col += 1) {
        for (let row = 0; row < moduleCount; row += 1) {
          if (qrcode2.isDark(row, col)) {
            darkCount += 1;
          }
        }
      }
      const ratio = Math.abs(100 * darkCount / moduleCount / moduleCount - 50) / 5;
      lostPoint += ratio * 10;
      return lostPoint;
    };
    return _this;
  })();
  var QRMath = (function() {
    const EXP_TABLE = new Array(256);
    const LOG_TABLE = new Array(256);
    for (let i = 0; i < 8; i += 1) {
      EXP_TABLE[i] = 1 << i;
    }
    for (let i = 8; i < 256; i += 1) {
      EXP_TABLE[i] = EXP_TABLE[i - 4] ^ EXP_TABLE[i - 5] ^ EXP_TABLE[i - 6] ^ EXP_TABLE[i - 8];
    }
    for (let i = 0; i < 255; i += 1) {
      LOG_TABLE[EXP_TABLE[i]] = i;
    }
    const _this = {};
    _this.glog = function(n) {
      if (n < 1) {
        throw "glog(" + n + ")";
      }
      return LOG_TABLE[n];
    };
    _this.gexp = function(n) {
      while (n < 0) {
        n += 255;
      }
      while (n >= 256) {
        n -= 255;
      }
      return EXP_TABLE[n];
    };
    return _this;
  })();
  var qrPolynomial = function(num, shift) {
    if (typeof num.length == "undefined") {
      throw num.length + "/" + shift;
    }
    const _num = (function() {
      let offset = 0;
      while (offset < num.length && num[offset] == 0) {
        offset += 1;
      }
      const _num2 = new Array(num.length - offset + shift);
      for (let i = 0; i < num.length - offset; i += 1) {
        _num2[i] = num[i + offset];
      }
      return _num2;
    })();
    const _this = {};
    _this.getAt = function(index) {
      return _num[index];
    };
    _this.getLength = function() {
      return _num.length;
    };
    _this.multiply = function(e) {
      const num2 = new Array(_this.getLength() + e.getLength() - 1);
      for (let i = 0; i < _this.getLength(); i += 1) {
        for (let j = 0; j < e.getLength(); j += 1) {
          num2[i + j] ^= QRMath.gexp(QRMath.glog(_this.getAt(i)) + QRMath.glog(e.getAt(j)));
        }
      }
      return qrPolynomial(num2, 0);
    };
    _this.mod = function(e) {
      if (_this.getLength() - e.getLength() < 0) {
        return _this;
      }
      const ratio = QRMath.glog(_this.getAt(0)) - QRMath.glog(e.getAt(0));
      const num2 = new Array(_this.getLength());
      for (let i = 0; i < _this.getLength(); i += 1) {
        num2[i] = _this.getAt(i);
      }
      for (let i = 0; i < e.getLength(); i += 1) {
        num2[i] ^= QRMath.gexp(QRMath.glog(e.getAt(i)) + ratio);
      }
      return qrPolynomial(num2, 0).mod(e);
    };
    return _this;
  };
  var QRRSBlock = (function() {
    const RS_BLOCK_TABLE = [
      // L
      // M
      // Q
      // H
      // 1
      [1, 26, 19],
      [1, 26, 16],
      [1, 26, 13],
      [1, 26, 9],
      // 2
      [1, 44, 34],
      [1, 44, 28],
      [1, 44, 22],
      [1, 44, 16],
      // 3
      [1, 70, 55],
      [1, 70, 44],
      [2, 35, 17],
      [2, 35, 13],
      // 4
      [1, 100, 80],
      [2, 50, 32],
      [2, 50, 24],
      [4, 25, 9],
      // 5
      [1, 134, 108],
      [2, 67, 43],
      [2, 33, 15, 2, 34, 16],
      [2, 33, 11, 2, 34, 12],
      // 6
      [2, 86, 68],
      [4, 43, 27],
      [4, 43, 19],
      [4, 43, 15],
      // 7
      [2, 98, 78],
      [4, 49, 31],
      [2, 32, 14, 4, 33, 15],
      [4, 39, 13, 1, 40, 14],
      // 8
      [2, 121, 97],
      [2, 60, 38, 2, 61, 39],
      [4, 40, 18, 2, 41, 19],
      [4, 40, 14, 2, 41, 15],
      // 9
      [2, 146, 116],
      [3, 58, 36, 2, 59, 37],
      [4, 36, 16, 4, 37, 17],
      [4, 36, 12, 4, 37, 13],
      // 10
      [2, 86, 68, 2, 87, 69],
      [4, 69, 43, 1, 70, 44],
      [6, 43, 19, 2, 44, 20],
      [6, 43, 15, 2, 44, 16],
      // 11
      [4, 101, 81],
      [1, 80, 50, 4, 81, 51],
      [4, 50, 22, 4, 51, 23],
      [3, 36, 12, 8, 37, 13],
      // 12
      [2, 116, 92, 2, 117, 93],
      [6, 58, 36, 2, 59, 37],
      [4, 46, 20, 6, 47, 21],
      [7, 42, 14, 4, 43, 15],
      // 13
      [4, 133, 107],
      [8, 59, 37, 1, 60, 38],
      [8, 44, 20, 4, 45, 21],
      [12, 33, 11, 4, 34, 12],
      // 14
      [3, 145, 115, 1, 146, 116],
      [4, 64, 40, 5, 65, 41],
      [11, 36, 16, 5, 37, 17],
      [11, 36, 12, 5, 37, 13],
      // 15
      [5, 109, 87, 1, 110, 88],
      [5, 65, 41, 5, 66, 42],
      [5, 54, 24, 7, 55, 25],
      [11, 36, 12, 7, 37, 13],
      // 16
      [5, 122, 98, 1, 123, 99],
      [7, 73, 45, 3, 74, 46],
      [15, 43, 19, 2, 44, 20],
      [3, 45, 15, 13, 46, 16],
      // 17
      [1, 135, 107, 5, 136, 108],
      [10, 74, 46, 1, 75, 47],
      [1, 50, 22, 15, 51, 23],
      [2, 42, 14, 17, 43, 15],
      // 18
      [5, 150, 120, 1, 151, 121],
      [9, 69, 43, 4, 70, 44],
      [17, 50, 22, 1, 51, 23],
      [2, 42, 14, 19, 43, 15],
      // 19
      [3, 141, 113, 4, 142, 114],
      [3, 70, 44, 11, 71, 45],
      [17, 47, 21, 4, 48, 22],
      [9, 39, 13, 16, 40, 14],
      // 20
      [3, 135, 107, 5, 136, 108],
      [3, 67, 41, 13, 68, 42],
      [15, 54, 24, 5, 55, 25],
      [15, 43, 15, 10, 44, 16],
      // 21
      [4, 144, 116, 4, 145, 117],
      [17, 68, 42],
      [17, 50, 22, 6, 51, 23],
      [19, 46, 16, 6, 47, 17],
      // 22
      [2, 139, 111, 7, 140, 112],
      [17, 74, 46],
      [7, 54, 24, 16, 55, 25],
      [34, 37, 13],
      // 23
      [4, 151, 121, 5, 152, 122],
      [4, 75, 47, 14, 76, 48],
      [11, 54, 24, 14, 55, 25],
      [16, 45, 15, 14, 46, 16],
      // 24
      [6, 147, 117, 4, 148, 118],
      [6, 73, 45, 14, 74, 46],
      [11, 54, 24, 16, 55, 25],
      [30, 46, 16, 2, 47, 17],
      // 25
      [8, 132, 106, 4, 133, 107],
      [8, 75, 47, 13, 76, 48],
      [7, 54, 24, 22, 55, 25],
      [22, 45, 15, 13, 46, 16],
      // 26
      [10, 142, 114, 2, 143, 115],
      [19, 74, 46, 4, 75, 47],
      [28, 50, 22, 6, 51, 23],
      [33, 46, 16, 4, 47, 17],
      // 27
      [8, 152, 122, 4, 153, 123],
      [22, 73, 45, 3, 74, 46],
      [8, 53, 23, 26, 54, 24],
      [12, 45, 15, 28, 46, 16],
      // 28
      [3, 147, 117, 10, 148, 118],
      [3, 73, 45, 23, 74, 46],
      [4, 54, 24, 31, 55, 25],
      [11, 45, 15, 31, 46, 16],
      // 29
      [7, 146, 116, 7, 147, 117],
      [21, 73, 45, 7, 74, 46],
      [1, 53, 23, 37, 54, 24],
      [19, 45, 15, 26, 46, 16],
      // 30
      [5, 145, 115, 10, 146, 116],
      [19, 75, 47, 10, 76, 48],
      [15, 54, 24, 25, 55, 25],
      [23, 45, 15, 25, 46, 16],
      // 31
      [13, 145, 115, 3, 146, 116],
      [2, 74, 46, 29, 75, 47],
      [42, 54, 24, 1, 55, 25],
      [23, 45, 15, 28, 46, 16],
      // 32
      [17, 145, 115],
      [10, 74, 46, 23, 75, 47],
      [10, 54, 24, 35, 55, 25],
      [19, 45, 15, 35, 46, 16],
      // 33
      [17, 145, 115, 1, 146, 116],
      [14, 74, 46, 21, 75, 47],
      [29, 54, 24, 19, 55, 25],
      [11, 45, 15, 46, 46, 16],
      // 34
      [13, 145, 115, 6, 146, 116],
      [14, 74, 46, 23, 75, 47],
      [44, 54, 24, 7, 55, 25],
      [59, 46, 16, 1, 47, 17],
      // 35
      [12, 151, 121, 7, 152, 122],
      [12, 75, 47, 26, 76, 48],
      [39, 54, 24, 14, 55, 25],
      [22, 45, 15, 41, 46, 16],
      // 36
      [6, 151, 121, 14, 152, 122],
      [6, 75, 47, 34, 76, 48],
      [46, 54, 24, 10, 55, 25],
      [2, 45, 15, 64, 46, 16],
      // 37
      [17, 152, 122, 4, 153, 123],
      [29, 74, 46, 14, 75, 47],
      [49, 54, 24, 10, 55, 25],
      [24, 45, 15, 46, 46, 16],
      // 38
      [4, 152, 122, 18, 153, 123],
      [13, 74, 46, 32, 75, 47],
      [48, 54, 24, 14, 55, 25],
      [42, 45, 15, 32, 46, 16],
      // 39
      [20, 147, 117, 4, 148, 118],
      [40, 75, 47, 7, 76, 48],
      [43, 54, 24, 22, 55, 25],
      [10, 45, 15, 67, 46, 16],
      // 40
      [19, 148, 118, 6, 149, 119],
      [18, 75, 47, 31, 76, 48],
      [34, 54, 24, 34, 55, 25],
      [20, 45, 15, 61, 46, 16]
    ];
    const qrRSBlock = function(totalCount, dataCount) {
      const _this2 = {};
      _this2.totalCount = totalCount;
      _this2.dataCount = dataCount;
      return _this2;
    };
    const _this = {};
    const getRsBlockTable = function(typeNumber, errorCorrectionLevel) {
      switch (errorCorrectionLevel) {
        case QRErrorCorrectionLevel.L:
          return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 0];
        case QRErrorCorrectionLevel.M:
          return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 1];
        case QRErrorCorrectionLevel.Q:
          return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 2];
        case QRErrorCorrectionLevel.H:
          return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 3];
        default:
          return void 0;
      }
    };
    _this.getRSBlocks = function(typeNumber, errorCorrectionLevel) {
      const rsBlock = getRsBlockTable(typeNumber, errorCorrectionLevel);
      if (typeof rsBlock == "undefined") {
        throw "bad rs block @ typeNumber:" + typeNumber + "/errorCorrectionLevel:" + errorCorrectionLevel;
      }
      const length = rsBlock.length / 3;
      const list = [];
      for (let i = 0; i < length; i += 1) {
        const count = rsBlock[i * 3 + 0];
        const totalCount = rsBlock[i * 3 + 1];
        const dataCount = rsBlock[i * 3 + 2];
        for (let j = 0; j < count; j += 1) {
          list.push(qrRSBlock(totalCount, dataCount));
        }
      }
      return list;
    };
    return _this;
  })();
  var qrBitBuffer = function() {
    const _buffer = [];
    let _length = 0;
    const _this = {};
    _this.getBuffer = function() {
      return _buffer;
    };
    _this.getAt = function(index) {
      const bufIndex = Math.floor(index / 8);
      return (_buffer[bufIndex] >>> 7 - index % 8 & 1) == 1;
    };
    _this.put = function(num, length) {
      for (let i = 0; i < length; i += 1) {
        _this.putBit((num >>> length - i - 1 & 1) == 1);
      }
    };
    _this.getLengthInBits = function() {
      return _length;
    };
    _this.putBit = function(bit) {
      const bufIndex = Math.floor(_length / 8);
      if (_buffer.length <= bufIndex) {
        _buffer.push(0);
      }
      if (bit) {
        _buffer[bufIndex] |= 128 >>> _length % 8;
      }
      _length += 1;
    };
    return _this;
  };
  var qrNumber = function(data) {
    const _mode = QRMode.MODE_NUMBER;
    const _data = data;
    const _this = {};
    _this.getMode = function() {
      return _mode;
    };
    _this.getLength = function(buffer) {
      return _data.length;
    };
    _this.write = function(buffer) {
      const data2 = _data;
      let i = 0;
      while (i + 2 < data2.length) {
        buffer.put(strToNum(data2.substring(i, i + 3)), 10);
        i += 3;
      }
      if (i < data2.length) {
        if (data2.length - i == 1) {
          buffer.put(strToNum(data2.substring(i, i + 1)), 4);
        } else if (data2.length - i == 2) {
          buffer.put(strToNum(data2.substring(i, i + 2)), 7);
        }
      }
    };
    const strToNum = function(s) {
      let num = 0;
      for (let i = 0; i < s.length; i += 1) {
        num = num * 10 + chatToNum(s.charAt(i));
      }
      return num;
    };
    const chatToNum = function(c) {
      if ("0" <= c && c <= "9") {
        return c.charCodeAt(0) - "0".charCodeAt(0);
      }
      throw "illegal char :" + c;
    };
    return _this;
  };
  var qrAlphaNum = function(data) {
    const _mode = QRMode.MODE_ALPHA_NUM;
    const _data = data;
    const _this = {};
    _this.getMode = function() {
      return _mode;
    };
    _this.getLength = function(buffer) {
      return _data.length;
    };
    _this.write = function(buffer) {
      const s = _data;
      let i = 0;
      while (i + 1 < s.length) {
        buffer.put(
          getCode(s.charAt(i)) * 45 + getCode(s.charAt(i + 1)),
          11
        );
        i += 2;
      }
      if (i < s.length) {
        buffer.put(getCode(s.charAt(i)), 6);
      }
    };
    const getCode = function(c) {
      if ("0" <= c && c <= "9") {
        return c.charCodeAt(0) - "0".charCodeAt(0);
      } else if ("A" <= c && c <= "Z") {
        return c.charCodeAt(0) - "A".charCodeAt(0) + 10;
      } else {
        switch (c) {
          case " ":
            return 36;
          case "$":
            return 37;
          case "%":
            return 38;
          case "*":
            return 39;
          case "+":
            return 40;
          case "-":
            return 41;
          case ".":
            return 42;
          case "/":
            return 43;
          case ":":
            return 44;
          default:
            throw "illegal char :" + c;
        }
      }
    };
    return _this;
  };
  var qr8BitByte = function(data) {
    const _mode = QRMode.MODE_8BIT_BYTE;
    const _data = data;
    const _bytes = qrcode.stringToBytes(data);
    const _this = {};
    _this.getMode = function() {
      return _mode;
    };
    _this.getLength = function(buffer) {
      return _bytes.length;
    };
    _this.write = function(buffer) {
      for (let i = 0; i < _bytes.length; i += 1) {
        buffer.put(_bytes[i], 8);
      }
    };
    return _this;
  };
  var qrKanji = function(data) {
    const _mode = QRMode.MODE_KANJI;
    const _data = data;
    const stringToBytes2 = qrcode.stringToBytes;
    !(function(c, code) {
      const test = stringToBytes2(c);
      if (test.length != 2 || (test[0] << 8 | test[1]) != code) {
        throw "sjis not supported.";
      }
    })("\u53CB", 38726);
    const _bytes = stringToBytes2(data);
    const _this = {};
    _this.getMode = function() {
      return _mode;
    };
    _this.getLength = function(buffer) {
      return ~~(_bytes.length / 2);
    };
    _this.write = function(buffer) {
      const data2 = _bytes;
      let i = 0;
      while (i + 1 < data2.length) {
        let c = (255 & data2[i]) << 8 | 255 & data2[i + 1];
        if (33088 <= c && c <= 40956) {
          c -= 33088;
        } else if (57408 <= c && c <= 60351) {
          c -= 49472;
        } else {
          throw "illegal char at " + (i + 1) + "/" + c;
        }
        c = (c >>> 8 & 255) * 192 + (c & 255);
        buffer.put(c, 13);
        i += 2;
      }
      if (i < data2.length) {
        throw "illegal char at " + (i + 1);
      }
    };
    return _this;
  };
  var byteArrayOutputStream = function() {
    const _bytes = [];
    const _this = {};
    _this.writeByte = function(b) {
      _bytes.push(b & 255);
    };
    _this.writeShort = function(i) {
      _this.writeByte(i);
      _this.writeByte(i >>> 8);
    };
    _this.writeBytes = function(b, off, len) {
      off = off || 0;
      len = len || b.length;
      for (let i = 0; i < len; i += 1) {
        _this.writeByte(b[i + off]);
      }
    };
    _this.writeString = function(s) {
      for (let i = 0; i < s.length; i += 1) {
        _this.writeByte(s.charCodeAt(i));
      }
    };
    _this.toByteArray = function() {
      return _bytes;
    };
    _this.toString = function() {
      let s = "";
      s += "[";
      for (let i = 0; i < _bytes.length; i += 1) {
        if (i > 0) {
          s += ",";
        }
        s += _bytes[i];
      }
      s += "]";
      return s;
    };
    return _this;
  };
  var base64EncodeOutputStream = function() {
    let _buffer = 0;
    let _buflen = 0;
    let _length = 0;
    let _base64 = "";
    const _this = {};
    const writeEncoded = function(b) {
      _base64 += String.fromCharCode(encode(b & 63));
    };
    const encode = function(n) {
      if (n < 0) {
        throw "n:" + n;
      } else if (n < 26) {
        return 65 + n;
      } else if (n < 52) {
        return 97 + (n - 26);
      } else if (n < 62) {
        return 48 + (n - 52);
      } else if (n == 62) {
        return 43;
      } else if (n == 63) {
        return 47;
      } else {
        throw "n:" + n;
      }
    };
    _this.writeByte = function(n) {
      _buffer = _buffer << 8 | n & 255;
      _buflen += 8;
      _length += 1;
      while (_buflen >= 6) {
        writeEncoded(_buffer >>> _buflen - 6);
        _buflen -= 6;
      }
    };
    _this.flush = function() {
      if (_buflen > 0) {
        writeEncoded(_buffer << 6 - _buflen);
        _buffer = 0;
        _buflen = 0;
      }
      if (_length % 3 != 0) {
        const padlen = 3 - _length % 3;
        for (let i = 0; i < padlen; i += 1) {
          _base64 += "=";
        }
      }
    };
    _this.toString = function() {
      return _base64;
    };
    return _this;
  };
  var base64DecodeInputStream = function(str) {
    const _str = str;
    let _pos = 0;
    let _buffer = 0;
    let _buflen = 0;
    const _this = {};
    _this.read = function() {
      while (_buflen < 8) {
        if (_pos >= _str.length) {
          if (_buflen == 0) {
            return -1;
          }
          throw "unexpected end of file./" + _buflen;
        }
        const c = _str.charAt(_pos);
        _pos += 1;
        if (c == "=") {
          _buflen = 0;
          return -1;
        } else if (c.match(/^\s$/)) {
          continue;
        }
        _buffer = _buffer << 6 | decode(c.charCodeAt(0));
        _buflen += 6;
      }
      const n = _buffer >>> _buflen - 8 & 255;
      _buflen -= 8;
      return n;
    };
    const decode = function(c) {
      if (65 <= c && c <= 90) {
        return c - 65;
      } else if (97 <= c && c <= 122) {
        return c - 97 + 26;
      } else if (48 <= c && c <= 57) {
        return c - 48 + 52;
      } else if (c == 43) {
        return 62;
      } else if (c == 47) {
        return 63;
      } else {
        throw "c:" + c;
      }
    };
    return _this;
  };
  var gifImage = function(width, height) {
    const _width = width;
    const _height = height;
    const _data = new Array(width * height);
    const _this = {};
    _this.setPixel = function(x, y, pixel) {
      _data[y * _width + x] = pixel;
    };
    _this.write = function(out) {
      out.writeString("GIF87a");
      out.writeShort(_width);
      out.writeShort(_height);
      out.writeByte(128);
      out.writeByte(0);
      out.writeByte(0);
      out.writeByte(0);
      out.writeByte(0);
      out.writeByte(0);
      out.writeByte(255);
      out.writeByte(255);
      out.writeByte(255);
      out.writeString(",");
      out.writeShort(0);
      out.writeShort(0);
      out.writeShort(_width);
      out.writeShort(_height);
      out.writeByte(0);
      const lzwMinCodeSize = 2;
      const raster = getLZWRaster(lzwMinCodeSize);
      out.writeByte(lzwMinCodeSize);
      let offset = 0;
      while (raster.length - offset > 255) {
        out.writeByte(255);
        out.writeBytes(raster, offset, 255);
        offset += 255;
      }
      out.writeByte(raster.length - offset);
      out.writeBytes(raster, offset, raster.length - offset);
      out.writeByte(0);
      out.writeString(";");
    };
    const bitOutputStream = function(out) {
      const _out = out;
      let _bitLength = 0;
      let _bitBuffer = 0;
      const _this2 = {};
      _this2.write = function(data, length) {
        if (data >>> length != 0) {
          throw "length over";
        }
        while (_bitLength + length >= 8) {
          _out.writeByte(255 & (data << _bitLength | _bitBuffer));
          length -= 8 - _bitLength;
          data >>>= 8 - _bitLength;
          _bitBuffer = 0;
          _bitLength = 0;
        }
        _bitBuffer = data << _bitLength | _bitBuffer;
        _bitLength = _bitLength + length;
      };
      _this2.flush = function() {
        if (_bitLength > 0) {
          _out.writeByte(_bitBuffer);
        }
      };
      return _this2;
    };
    const getLZWRaster = function(lzwMinCodeSize) {
      const clearCode = 1 << lzwMinCodeSize;
      const endCode = (1 << lzwMinCodeSize) + 1;
      let bitLength = lzwMinCodeSize + 1;
      const table = lzwTable();
      for (let i = 0; i < clearCode; i += 1) {
        table.add(String.fromCharCode(i));
      }
      table.add(String.fromCharCode(clearCode));
      table.add(String.fromCharCode(endCode));
      const byteOut = byteArrayOutputStream();
      const bitOut = bitOutputStream(byteOut);
      bitOut.write(clearCode, bitLength);
      let dataIndex = 0;
      let s = String.fromCharCode(_data[dataIndex]);
      dataIndex += 1;
      while (dataIndex < _data.length) {
        const c = String.fromCharCode(_data[dataIndex]);
        dataIndex += 1;
        if (table.contains(s + c)) {
          s = s + c;
        } else {
          bitOut.write(table.indexOf(s), bitLength);
          if (table.size() < 4095) {
            if (table.size() == 1 << bitLength) {
              bitLength += 1;
            }
            table.add(s + c);
          }
          s = c;
        }
      }
      bitOut.write(table.indexOf(s), bitLength);
      bitOut.write(endCode, bitLength);
      bitOut.flush();
      return byteOut.toByteArray();
    };
    const lzwTable = function() {
      const _map = {};
      let _size = 0;
      const _this2 = {};
      _this2.add = function(key) {
        if (_this2.contains(key)) {
          throw "dup key:" + key;
        }
        _map[key] = _size;
        _size += 1;
      };
      _this2.size = function() {
        return _size;
      };
      _this2.indexOf = function(key) {
        return _map[key];
      };
      _this2.contains = function(key) {
        return typeof _map[key] != "undefined";
      };
      return _this2;
    };
    return _this;
  };
  var createDataURL = function(width, height, getPixel) {
    const gif = gifImage(width, height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        gif.setPixel(x, y, getPixel(x, y));
      }
    }
    const b = byteArrayOutputStream();
    gif.write(b);
    const base64 = base64EncodeOutputStream();
    const bytes = b.toByteArray();
    for (let i = 0; i < bytes.length; i += 1) {
      base64.writeByte(bytes[i]);
    }
    base64.flush();
    return "data:image/gif;base64," + base64;
  };
  var qrcode_default = qrcode;
  var stringToBytes = qrcode.stringToBytes;

  // src/household/static/ui/ts/payloads.ts
  function buildProjectCreatePayload(input) {
    const payload = {
      title: input.title,
      description: input.description ?? "",
      scope: input.scope ?? null,
      priority: input.priority ?? "medium",
      status: input.status ?? "active",
      metadata: { notes: input.notes ?? "" },
      actor: input.actor
    };
    if (input.place !== void 0) {
      payload.place = input.place || null;
    }
    return payload;
  }
  function buildProjectUpdatePayload(input) {
    const payload = {
      title: input.title,
      description: input.description ?? "",
      scope: input.scope ?? null,
      priority: input.priority ?? "medium",
      status: input.status ?? "active",
      metadata: { notes: input.notes ?? "" },
      actor: input.actor
    };
    if (input.hasPlaceField) {
      payload.place = input.place || null;
      payload.clear_place = !input.place;
    }
    return payload;
  }
  function buildProjectMovePayload(input) {
    return {
      new_scope: input.newScope,
      cascade_tasks: input.cascadeTasks ?? "none",
      actor: input.actor
    };
  }
  function buildTaskCreatePayload(input) {
    const payload = {
      title: input.title,
      project_id: input.projectId ?? null,
      scope: input.scope ?? null,
      priority: input.priority ?? "inherit",
      actor: input.actor
    };
    if (input.status) payload.status = input.status;
    if (input.description !== void 0) payload.description = input.description;
    if (input.includePlace) {
      payload.place = input.place || "inherit";
    } else if (input.place) {
      payload.place = input.place;
    }
    if (input.dueAt !== void 0) payload.due_at = input.dueAt;
    if (input.deferUntil !== void 0) payload.defer_until = input.deferUntil;
    if (input.recurrence !== void 0) payload.recurrence = input.recurrence;
    if (input.remindAt !== void 0) payload.remind_at = input.remindAt;
    if (input.tags !== void 0 && input.tags !== null) payload.tags = input.tags;
    if (input.clientRequestId !== void 0 && input.clientRequestId !== null) {
      payload.client_request_id = input.clientRequestId;
    }
    if (input.notes !== void 0 || input.checklist !== void 0 || input.checklistOrdered !== void 0) {
      payload.metadata = {
        notes: input.notes ?? "",
        ...input.checklist !== void 0 && input.checklist !== null ? { checklist: input.checklist } : {},
        ...input.checklistOrdered !== void 0 && input.checklistOrdered !== null ? { checklist_ordered: input.checklistOrdered } : {}
      };
    }
    return payload;
  }
  function buildTaskGraphCreatePayload(input, blockers) {
    return {
      ...buildTaskCreatePayload(input),
      blockers
    };
  }
  function buildTaskUpdatePayload(input) {
    const projVal = input.projectId ?? null;
    const dueVal = input.dueAt ?? null;
    const deferVal = input.deferUntil ?? null;
    const recVal = input.recurrence ?? null;
    const remVal = input.remindAt ?? null;
    const payload = {
      title: input.title,
      description: input.description ?? "",
      project_id: projVal,
      clear_project: !projVal,
      scope: input.scope ?? null,
      priority: input.priority ?? "inherit",
      due_at: dueVal,
      clear_due_at: !dueVal,
      defer_until: deferVal,
      clear_defer_until: !deferVal,
      recurrence: recVal,
      clear_recurrence: !recVal,
      remind_at: remVal,
      clear_remind_at: !remVal,
      tags: input.tags ?? [],
      metadata: { notes: input.notes ?? "" },
      actor: input.actor
    };
    if (input.status) {
      payload.status = input.status;
    }
    if (input.hasPlaceField) {
      payload.place = input.place || "inherit";
      payload.clear_place = !input.place || input.place === "inherit";
    }
    return payload;
  }
  function buildDependencyCreatePayload(input) {
    if (!input.depType) return null;
    const payload = { dep_type: input.depType, actor: input.actor };
    if (input.depType === "task") {
      if (!input.targetTaskId) return null;
      payload.target_task_id = input.targetTaskId;
      return payload;
    }
    if (input.depType === "date") {
      if (!input.unlockAt) return null;
      payload.unlock_at = input.unlockAt;
      return payload;
    }
    if (input.depType === "email") {
      const desc = (input.description ?? "").trim();
      const q = (input.sourceQuery ?? "").trim();
      if (!desc && !q) return null;
      payload.description = desc || `Waiting on email (${q})`;
      payload.source_query = q;
      return payload;
    }
    return null;
  }
  function buildDependencyUpdatePayload(input) {
    const payload = { actor: input.actor };
    if (input.description !== void 0) payload.description = input.description;
    if (input.sourceQuery !== void 0) payload.source_query = input.sourceQuery;
    if (input.unlockAt !== void 0) payload.unlock_at = input.unlockAt;
    return payload;
  }
  function buildDependencyResolvePayload(input) {
    const payload = {
      status: input.status ?? "satisfied",
      satisfied_by: input.satisfiedBy
    };
    if (input.note !== void 0) payload.note = input.note;
    return payload;
  }

  // src/household/static/ui/ts/dom.ts
  function byId(id) {
    const el = document.getElementById(id);
    if (!el) {
      throw new Error(`Missing required DOM element #${id}`);
    }
    return el;
  }
  function maybeById(id) {
    return document.getElementById(id);
  }
  function inputEl(id) {
    return byId(id);
  }
  function maybeInputEl(id) {
    return maybeById(id);
  }
  function selectEl(id) {
    return byId(id);
  }
  function maybeSelectEl(id) {
    return maybeById(id);
  }
  function textareaEl(id) {
    return byId(id);
  }
  function buttonEl(id) {
    return byId(id);
  }
  function maybeButtonEl(id) {
    return maybeById(id);
  }

  // src/household/static/ui/ts/history.ts
  var VALID_TABS = /* @__PURE__ */ new Set(["next", "projects", "lists"]);
  function cloneFilterState(filter) {
    return {
      open: Boolean(filter.open),
      projectId: filter.projectId || null,
      tags: Array.isArray(filter.tags) ? [...filter.tags] : [],
      query: typeof filter.query === "string" ? filter.query : "",
      includeDone: Boolean(filter.includeDone),
      blockedOnly: Boolean(filter.blockedOnly),
      upcoming: Boolean(filter.upcoming),
      showLater: Boolean(filter.showLater),
      scope: typeof filter.scope === "string" && filter.scope.trim() ? filter.scope.trim() : null
    };
  }
  function normalizeNavSnapshot(snap) {
    const filter = cloneFilterState(snap.filter);
    const trimmedQuery = filter.query.trim();
    const hasFilter = Boolean(filter.projectId) || filter.tags.length > 0 || trimmedQuery.length > 0 || filter.includeDone || filter.blockedOnly || filter.upcoming || filter.showLater || Boolean(filter.scope);
    filter.query = trimmedQuery;
    filter.open = hasFilter;
    if (!filter.upcoming) {
      filter.showLater = false;
    }
    return {
      hhNav: true,
      tab: snap.tab,
      filter
    };
  }
  function createNavSnapshot(tab, filter) {
    return normalizeNavSnapshot({
      hhNav: true,
      tab,
      filter
    });
  }
  function isNavSnapshot(value) {
    if (!value || typeof value !== "object") return false;
    const v = value;
    if (v.hhNav !== true) return false;
    if (typeof v.tab !== "string" || !VALID_TABS.has(v.tab)) return false;
    if (!v.filter || typeof v.filter !== "object") return false;
    return true;
  }
  function isOverlaySentinel(value) {
    return Boolean(value && typeof value === "object" && value.hhOverlay === true);
  }
  function navSnapshotsEqual(a, b) {
    const na = normalizeNavSnapshot(a);
    const nb = normalizeNavSnapshot(b);
    if (na.tab !== nb.tab) return false;
    const fa = na.filter;
    const fb = nb.filter;
    if (fa.open !== fb.open || fa.projectId !== fb.projectId || fa.query !== fb.query || fa.includeDone !== fb.includeDone || fa.blockedOnly !== fb.blockedOnly || fa.upcoming !== fb.upcoming || fa.showLater !== fb.showLater || fa.scope !== fb.scope || fa.tags.length !== fb.tags.length) {
      return false;
    }
    for (let i = 0; i < fa.tags.length; i++) {
      if (fa.tags[i] !== fb.tags[i]) return false;
    }
    return true;
  }
  function createNavController(options) {
    const { history, getSnapshot, applySnapshot, getTopOpenOverlay: getTopOpenOverlay2 } = options;
    let hasOverlaySentinel = false;
    let poppingStaleSentinel = false;
    let pendingPush = null;
    let isApplyingHistory = false;
    let initialized = false;
    const commitPush = (next) => {
      const normalized = normalizeNavSnapshot(next);
      if (hasOverlaySentinel && !getTopOpenOverlay2()) {
        history.replaceState(normalized, "");
        hasOverlaySentinel = false;
        return;
      }
      const current = history.state;
      if (isNavSnapshot(current) && navSnapshotsEqual(current, normalized)) {
        return;
      }
      history.pushState(normalized, "");
    };
    const syncOverlaySentinel = () => {
      if (!initialized || isApplyingHistory) return;
      if (getTopOpenOverlay2()) {
        if (!hasOverlaySentinel && !poppingStaleSentinel) {
          const sentinel = { hhOverlay: true };
          history.pushState(sentinel, "");
          hasOverlaySentinel = true;
        }
        return;
      }
      if (hasOverlaySentinel) {
        hasOverlaySentinel = false;
        if (isOverlaySentinel(history.state) && typeof history.back === "function") {
          poppingStaleSentinel = true;
          history.back();
        }
      }
    };
    const init = () => {
      initialized = true;
      const snap = normalizeNavSnapshot(getSnapshot());
      history.replaceState(snap, "");
    };
    const push = () => {
      if (!initialized || isApplyingHistory) return;
      const next = normalizeNavSnapshot(getSnapshot());
      if (poppingStaleSentinel) {
        pendingPush = next;
        return;
      }
      commitPush(next);
    };
    const replace = () => {
      if (!initialized || isApplyingHistory) return;
      if (hasOverlaySentinel && getTopOpenOverlay2()) return;
      if (poppingStaleSentinel) return;
      const next = normalizeNavSnapshot(getSnapshot());
      history.replaceState(next, "");
      if (hasOverlaySentinel) {
        hasOverlaySentinel = false;
      }
    };
    const handlePopState = (state) => {
      if (poppingStaleSentinel) {
        poppingStaleSentinel = false;
        const queued = pendingPush;
        pendingPush = null;
        if (getTopOpenOverlay2()) {
          syncOverlaySentinel();
          return;
        }
        if (queued) {
          commitPush(queued);
        }
        return;
      }
      hasOverlaySentinel = false;
      const top = getTopOpenOverlay2();
      if (top) {
        top.close();
        syncOverlaySentinel();
        return;
      }
      if (!isNavSnapshot(state)) return;
      const current = normalizeNavSnapshot(getSnapshot());
      if (navSnapshotsEqual(current, state)) return;
      isApplyingHistory = true;
      try {
        applySnapshot(normalizeNavSnapshot(state));
      } finally {
        isApplyingHistory = false;
      }
    };
    return {
      init,
      push,
      replace,
      syncOverlaySentinel,
      handlePopState
    };
  }
  var activeController = null;
  function setActiveNavController(controller) {
    activeController = controller;
  }
  function pushNavState() {
    activeController?.push();
  }
  function replaceNavState() {
    activeController?.replace();
  }

  // src/household/static/ui/ts/projects.ts
  var PRIORITY_RANK = {
    high: 0,
    medium: 1,
    low: 2
  };
  function projectPriorityRank(priority) {
    return PRIORITY_RANK[(priority || "medium").toLowerCase()] ?? 1;
  }
  function getProjectCounts(projTasks) {
    const nNext = projTasks.filter(
      (t) => (t.status === "todo" || t.status === "in_progress") && !(t.blockers || []).length
    ).length;
    const nBlocked = projTasks.filter(
      (t) => (t.status === "todo" || t.status === "in_progress") && (t.blockers || []).length > 0
    ).length;
    const nOnHold = projTasks.filter((t) => t.status === "on_hold").length;
    const nDone = projTasks.filter((t) => t.status === "done").length;
    return { nNext, nBlocked, nOnHold, nDone };
  }
  function isProjectInferredBlocked(project, counts) {
    if (project.status !== "active" || project._queued) return false;
    return counts.nBlocked > 0 && counts.nNext === 0 && counts.nOnHold === 0;
  }
  function getProjectLastActivityMs(project, allTasks) {
    if (project._queued) return Number.MAX_SAFE_INTEGER;
    let latest = 0;
    const bump = (iso) => {
      if (!iso) return;
      const ms = Date.parse(iso);
      if (!Number.isNaN(ms) && ms > latest) latest = ms;
    };
    bump(project.updated_at);
    bump(project.created_at);
    for (const t of allTasks) {
      if (t.project_id !== project.id) continue;
      bump(t.updated_at);
      bump(t.completed_at);
      bump(t.created_at);
    }
    return latest;
  }
  function sortProjects(projects, allTasks) {
    const activity = /* @__PURE__ */ new Map();
    for (const p of projects) {
      activity.set(p.id, getProjectLastActivityMs(p, allTasks));
    }
    return [...projects].sort((a, b) => {
      const prioDiff = projectPriorityRank(a.priority) - projectPriorityRank(b.priority);
      if (prioDiff !== 0) return prioDiff;
      const timeDiff = (activity.get(b.id) ?? 0) - (activity.get(a.id) ?? 0);
      if (timeDiff !== 0) return timeDiff;
      return a.title.localeCompare(b.title);
    });
  }

  // src/household/static/ui/ts/api.ts
  var unauthorizedHandler = null;
  function setUnauthorizedHandler(fn) {
    unauthorizedHandler = fn;
  }
  function isConnectivityError(err) {
    if (!err || typeof err !== "object") return false;
    const e = err;
    if (e.isNetworkError) return true;
    const status = e.status;
    return status === 502 || status === 503 || status === 504 || status === 0;
  }
  function formatErrorDetail(detail) {
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      const parts = detail.map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const obj = item;
          const loc = Array.isArray(obj.loc) ? obj.loc.filter((seg) => seg !== "body").join(".") : "";
          const msg = typeof obj.msg === "string" ? obj.msg : "";
          if (loc && msg) return `${loc}: ${msg}`;
          if (msg) return msg;
        }
        return JSON.stringify(item);
      }).filter(Boolean);
      return parts.join("; ");
    }
    if (detail && typeof detail === "object") {
      const obj = detail;
      if (typeof obj.message === "string") return obj.message;
      if (typeof obj.error === "string") return obj.error;
      return JSON.stringify(detail);
    }
    return "";
  }
  async function api(path, opts = {}, timeoutMs) {
    const method = String(opts.method || "GET").toUpperCase();
    const effectiveTimeout = timeoutMs ?? (method === "GET" ? 2500 : 1e4);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), effectiveTimeout);
    try {
      const res = await fetch(path, {
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        ...opts
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({ detail: res.statusText }));
        const err = new Error(formatErrorDetail(errBody.detail) || `HTTP ${res.status}`);
        err.status = res.status;
        if (res.status === 401 && !path.startsWith("/api/auth/") && unauthorizedHandler) {
          unauthorizedHandler();
        }
        throw err;
      }
      return await res.json();
    } catch (rawErr) {
      const err = rawErr;
      if (err.name === "AbortError" || err instanceof TypeError) {
        const netErr = new Error("Backend unreachable");
        netErr.isNetworkError = true;
        throw netErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  // src/household/static/ui/ts/sync.ts
  var authEnabled = false;
  var authViaTailnet = false;
  var authStatusLoaded = false;
  function getAuthStatusLabel() {
    if (!authStatusLoaded) return "Checking\u2026";
    if (!authEnabled) return "Off";
    return authViaTailnet ? "Tailscale VPN" : "Session cookie";
  }
  function updateSignOutButton() {
    const btn = maybeById("prefs-signout-btn");
    if (btn) {
      btn.style.display = authEnabled && !authViaTailnet ? "block" : "none";
    }
  }
  async function refreshAuthStatus() {
    try {
      const res = await fetch("/api/auth/status", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      authEnabled = Boolean(data.enabled);
      authViaTailnet = Boolean(data.via_tailnet);
      authStatusLoaded = true;
      updateSignOutButton();
    } catch {
    }
  }
  function openAuthModal(message = "Enter your household passphrase to continue.") {
    const modal = maybeById("auth-modal");
    if (!modal) return;
    const msgEl = maybeById("auth-message");
    if (msgEl) msgEl.textContent = message;
    const errEl = maybeById("auth-error");
    if (errEl) {
      errEl.style.display = "none";
      errEl.textContent = "";
    }
    modal.classList.add("open");
    setTimeout(() => maybeInputEl("auth-passphrase")?.focus(), 40);
  }
  function closeAuthModal() {
    maybeById("auth-modal")?.classList.remove("open");
    const inp = maybeInputEl("auth-passphrase");
    if (inp) inp.value = "";
  }
  async function recheckAuthIfLocked() {
    if (!maybeById("auth-modal")?.classList.contains("open")) return;
    try {
      const res = await fetch("/api/auth/status", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      authEnabled = Boolean(data.enabled);
      authViaTailnet = Boolean(data.via_tailnet);
      authStatusLoaded = true;
      updateSignOutButton();
      if (!authEnabled || data.authenticated) {
        closeAuthModal();
        loadHouseholdConfig();
        syncAndRefresh(false);
        connectLiveUpdates();
      }
    } catch {
    }
  }
  function extractAndStripUrlToken() {
    try {
      let token = null;
      const url = new URL(window.location.href);
      if (url.hash) {
        const hashParams = new URLSearchParams(url.hash.replace(/^#/, ""));
        const ht = hashParams.get("token");
        if (ht) {
          token = ht.trim();
          hashParams.delete("token");
          const nextHash = hashParams.toString();
          url.hash = nextHash ? `#${nextHash}` : "";
        }
      }
      if (!token && url.searchParams.has("token")) {
        const qt = url.searchParams.get("token");
        if (qt) token = qt.trim();
        url.searchParams.delete("token");
      }
      if (token) {
        window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
      }
      return token;
    } catch {
      return null;
    }
  }
  async function checkAndConsumeAuthBootstrap() {
    const urlToken = extractAndStripUrlToken();
    if (urlToken) {
      try {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ passphrase: urlToken })
        });
        if (res.ok) {
          authEnabled = true;
          authViaTailnet = false;
          updateSignOutButton();
          closeAuthModal();
          toast("Signed in");
          return true;
        }
      } catch {
      }
    }
    try {
      const res = await fetch("/api/auth/status", { cache: "no-store" });
      if (!res.ok) return true;
      const data = await res.json();
      authEnabled = Boolean(data.enabled);
      authViaTailnet = Boolean(data.via_tailnet);
      authStatusLoaded = true;
      updateSignOutButton();
      if (authEnabled && !data.authenticated) {
        openAuthModal("Enter your household passphrase to continue.");
        return false;
      }
      return true;
    } catch {
      return true;
    }
  }
  async function submitAuthLogin(e) {
    e.preventDefault();
    const inp = inputEl("auth-passphrase");
    const errEl = byId("auth-error");
    const btn = maybeButtonEl("auth-submit-btn");
    const passphrase = inp.value.trim();
    if (!passphrase) return;
    errEl.style.display = "none";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Signing in\u2026";
    }
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        errEl.textContent = body.detail || "Invalid passphrase";
        errEl.style.display = "block";
        return;
      }
      authEnabled = true;
      authViaTailnet = false;
      authStatusLoaded = true;
      await refreshAuthStatus();
      updateSignOutButton();
      closeAuthModal();
      toast("Signed in");
      loadHouseholdConfig();
      syncAndRefresh(false);
      connectLiveUpdates();
    } catch {
      errEl.textContent = "Server unreachable \u2014 try again when online.";
      errEl.style.display = "block";
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Sign In";
      }
    }
  }
  async function logoutAuth() {
    if (!confirm("Sign out of Household on this device? You'll need your household passphrase to sign back in.")) {
      return;
    }
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
    }
    closePrefsModal();
    disconnectLiveUpdates();
    openAuthModal("Signed out. Enter your household passphrase to sign back in.");
  }
  setUnauthorizedHandler(() => {
    authEnabled = true;
    authViaTailnet = false;
    updateSignOutButton();
    openAuthModal("Session expired \u2014 sign in to sync.");
  });
  function shortAgentError(msg) {
    const s = String(msg || "Agent unavailable");
    if (/spending cap|spend cap|429|too_many_requests|rate_limit/i.test(s)) {
      return "AI spend cap / rate limit reached";
    }
    return s.length > 110 ? s.slice(0, 107) + "..." : s;
  }
  function updateConnectionUI() {
    const dot = byId("conn-dot");
    const banner = byId("conn-banner");
    const bannerText = byId("conn-banner-text");
    const agentDot = byId("agent-dot");
    const chatBtnLabel = byId("chat-btn-label");
    const agentBanner = byId("agent-banner");
    const agentBannerText = byId("agent-banner-text");
    const chatSend = buttonEl("chat-send");
    const chatInput = textareaEl("chat-input");
    const qCount = app.outbox.length;
    const aCount = app.agentOutbox.length;
    dot.classList.remove("offline", "syncing");
    banner.classList.remove("visible", "syncing");
    if (app.isSyncing && qCount > 0) {
      dot.classList.add("syncing");
      dot.title = "Syncing tasks";
      banner.classList.add("visible", "syncing");
      bannerText.textContent = `Reconnected \u2014 syncing ${qCount} queued task change(s)...`;
    } else if (app.isOffline) {
      dot.classList.add("offline");
      dot.title = "Backend offline";
      banner.classList.add("visible");
      const suffix = qCount ? ` (${qCount} task change${qCount === 1 ? "" : "s"} queued)` : "";
      bannerText.textContent = `Offline \u2014 server unreachable${suffix}. Changes are saved locally and will sync automatically when reconnected.`;
    } else {
      dot.title = "Backend connected";
      if (qCount > 0) {
        banner.classList.add("visible", "syncing");
        bannerText.textContent = `${qCount} queued task change(s) waiting to sync.`;
      }
    }
    agentDot.classList.remove("syncing", "queued", "error");
    agentBanner.classList.remove("visible", "syncing");
    chatSend.classList.remove("offline-mode");
    chatBtnLabel.textContent = aCount > 0 ? `Agent \xB7 ${aCount}` : "Agent";
    if (app.isAgentSyncing) {
      agentDot.classList.add("syncing");
      agentDot.title = "Agent syncing";
      agentBanner.classList.add("visible", "syncing");
      agentBannerText.textContent = `Sending ${aCount} queued Agent message(s)...`;
    } else if (app.agentStatus === "error") {
      agentDot.classList.add("error");
      agentDot.title = `Agent error: ${shortAgentError(app.agentLastError)}`;
      agentBanner.classList.add("visible");
      const qSuffix = aCount ? ` \xB7 ${aCount} queued` : "";
      agentBannerText.textContent = `Agent unavailable: ${shortAgentError(app.agentLastError)}${qSuffix}.`;
      if (!chatSend.disabled) chatSend.textContent = "Queue";
      chatSend.classList.add("offline-mode");
      chatInput.placeholder = "Agent unavailable \u2014 queue a message...";
    } else if (app.isOffline || aCount > 0) {
      agentDot.classList.add("queued");
      agentDot.title = app.isOffline ? "Agent offline" : `${aCount} Agent message(s) queued`;
      agentBanner.classList.add("visible", ...app.isOffline ? [] : ["syncing"]);
      agentBannerText.textContent = app.isOffline ? `Offline \u2014 ${aCount ? `${aCount} Agent message(s) queued` : "messages will queue until reconnected"}.` : `${aCount} queued Agent message(s) waiting to send.`;
      if (app.isOffline) {
        if (!chatSend.disabled) chatSend.textContent = "Queue";
        chatSend.classList.add("offline-mode");
        chatInput.placeholder = "Offline \u2014 queue a message for Agent...";
      } else {
        if (!chatSend.disabled) chatSend.textContent = "Send";
        chatInput.placeholder = "Message Agent...";
      }
    } else {
      agentDot.title = "Agent ready";
      if (!chatSend.disabled) chatSend.textContent = "Send";
      chatInput.placeholder = "Message Agent...";
    }
  }
  function setOffline(offline) {
    const changed = app.isOffline !== offline;
    app.isOffline = offline;
    updateConnectionUI();
    if (changed && !offline) {
      if (app.outbox.length > 0) flushOutbox();
      if (app.agentOutbox.length > 0 && app.agentStatus !== "error") flushAgentOutbox();
    }
  }
  async function reloadApp() {
    try {
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) await reg.update().catch(() => {
        });
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3e3);
      const res = await fetch(`/?_reload=${Date.now()}`, { cache: "no-store", signal: controller.signal });
      clearTimeout(timer);
      if (res && res.ok && "caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.open(k).then((c) => c.put("/", res.clone()))));
      }
    } catch {
    }
    window.location.reload();
  }
  function outboxDedupeKey(item) {
    const k = item.kind;
    if (k === "create_task" || k === "create_project") {
      const rawPayload = item.payload || {};
      const { client_request_id: _ignoredReqId, ...stablePayload } = rawPayload;
      return `${k}:${JSON.stringify(stablePayload)}`;
    }
    if (k === "complete_task" || k === "reopen_task" || k === "delete_task") {
      return `${k}:${item.taskId || ""}`;
    }
    if (k === "delete_project") {
      return `${k}:${item.projectId || ""}`;
    }
    if (k === "resolve_dep") {
      return `${k}:${item.depId || ""}`;
    }
    if (k === "add_dependency") {
      return `${k}:${item.taskId || ""}:${JSON.stringify(item.payload || {})}`;
    }
    return null;
  }
  function enqueueAction(item) {
    const key = outboxDedupeKey(item);
    if (key && app.outbox.some((existing) => outboxDedupeKey(existing) === key)) {
      return false;
    }
    app.outbox.push({
      id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      ...item
    });
    saveOutbox();
    return true;
  }
  function enqueueAgentMessage(payload) {
    app.agentOutbox.push({
      id: `aq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      kind: "agent_message",
      payload
    });
    saveAgentOutbox();
    return true;
  }
  async function flushAgentOutbox({ force = false } = {}) {
    if (app.isAgentSyncing || app.agentOutbox.length === 0) return false;
    if (!force && (app.isOffline || app.agentStatus === "error")) return false;
    app.isAgentSyncing = true;
    updateConnectionUI();
    let sentAny = false;
    const agentReplies = [];
    while (app.agentOutbox.length > 0) {
      const item = app.agentOutbox[0];
      try {
        const res = await api(
          "/api/agent",
          { method: "POST", body: JSON.stringify(item.payload) },
          12e4
        );
        agentReplies.push({ sender: item.payload.sender, reply: res.reply });
        app.agentOutbox.shift();
        app.agentStatus = "ok";
        app.agentLastError = "";
        saveAgentOutbox();
        sentAny = true;
      } catch (rawErr) {
        const err = rawErr;
        if (err && err.status === 401) {
          openAuthModal("Session expired \u2014 sign in to sync your queued messages.");
          break;
        }
        if (err && err.isNetworkError) {
          app.isOffline = true;
          break;
        }
        app.agentStatus = "error";
        app.agentLastError = err.message || "Agent unavailable";
        break;
      }
    }
    app.isAgentSyncing = false;
    updateConnectionUI();
    if (agentReplies.length > 0) {
      for (const r of agentReplies) {
        appendChatMessage(r.sender, "agent", r.reply);
      }
      toast("Agent replied to queued message \u2014 tap Agent to view");
      refresh();
    }
    return sentAny;
  }
  async function retryAgentQueue() {
    app.agentStatus = "ok";
    app.agentLastError = "";
    updateConnectionUI();
    if (app.agentOutbox.length > 0) {
      const ok = await flushAgentOutbox({ force: true });
      if (!ok && app.agentStatus === "error") {
        toast(`Agent still unavailable: ${shortAgentError(app.agentLastError)}`);
      }
    } else {
      toast("Agent status reset");
    }
  }
  function clearAgentQueue() {
    const n = app.agentOutbox.length;
    app.agentOutbox = [];
    app.agentStatus = "ok";
    app.agentLastError = "";
    saveAgentOutbox();
    toast(n ? `Cleared ${n} queued Agent message(s)` : "Agent queue cleared");
  }
  async function flushOutbox() {
    if (app.isSyncing || app.outbox.length === 0) return false;
    app.isSyncing = true;
    updateConnectionUI();
    let syncedAny = false;
    while (app.outbox.length > 0) {
      const item = app.outbox[0];
      try {
        if (item.kind === "create_task") {
          if (Array.isArray(item.pendingBlockers) && item.pendingBlockers.length > 0) {
            await api("/api/tasks/graph", {
              method: "POST",
              body: JSON.stringify({
                ...item.payload,
                blockers: item.pendingBlockers.map((bp) => bp.payload || bp)
              })
            });
          } else {
            await api("/api/tasks", {
              method: "POST",
              body: JSON.stringify(item.payload)
            });
          }
        } else if (item.kind === "create_project") {
          await api("/api/projects", { method: "POST", body: JSON.stringify(item.payload) });
        } else if (item.kind === "complete_task" && item.taskId) {
          await api(`/api/tasks/${encodeURIComponent(item.taskId)}/complete`, {
            method: "POST",
            body: JSON.stringify(item.payload)
          });
        } else if (item.kind === "resolve_dep" && item.depId) {
          await api(`/api/dependencies/${encodeURIComponent(item.depId)}/resolve`, {
            method: "POST",
            body: JSON.stringify(item.payload)
          });
        } else if (item.kind === "move_project" && item.projectId) {
          await api(`/api/projects/${encodeURIComponent(item.projectId)}/move`, {
            method: "POST",
            body: JSON.stringify(item.payload)
          });
        } else if (item.kind === "update_project" && item.projectId) {
          await api(`/api/projects/${encodeURIComponent(item.projectId)}`, {
            method: "PATCH",
            body: JSON.stringify(item.payload)
          });
        } else if (item.kind === "update_task" && item.taskId) {
          await api(`/api/tasks/${encodeURIComponent(item.taskId)}`, {
            method: "PATCH",
            body: JSON.stringify(item.payload)
          });
        } else if (item.kind === "checklist_ops" && item.taskId) {
          await api(`/api/tasks/${encodeURIComponent(item.taskId)}/checklist`, {
            method: "POST",
            body: JSON.stringify(item.payload)
          });
        } else if (item.kind === "reopen_task" && item.taskId) {
          await api(`/api/tasks/${encodeURIComponent(item.taskId)}/reopen`, {
            method: "POST",
            body: JSON.stringify(item.payload)
          });
        } else if (item.kind === "delete_task" && item.taskId) {
          const q = new URLSearchParams({
            delete_downstream: item.deleteDownstream ? "true" : "false",
            actor: item.actor || "Shared"
          });
          await api(`/api/tasks/${encodeURIComponent(item.taskId)}?${q.toString()}`, {
            method: "DELETE"
          });
        } else if (item.kind === "add_dependency" && item.taskId) {
          await api(`/api/tasks/${encodeURIComponent(item.taskId)}/dependencies`, {
            method: "POST",
            body: JSON.stringify(item.payload)
          });
        } else if (item.kind === "delete_project" && item.projectId) {
          const q = new URLSearchParams({
            delete_tasks: item.deleteTasks ? "true" : "false",
            actor: item.actor || "Shared"
          });
          await api(`/api/projects/${encodeURIComponent(item.projectId)}?${q.toString()}`, {
            method: "DELETE"
          });
        }
        app.outbox.shift();
        saveOutbox();
        syncedAny = true;
      } catch (rawErr) {
        const err = rawErr;
        if (err?.status === 401) {
          openAuthModal("Session expired \u2014 sign in to sync your queued changes.");
          break;
        }
        if (isConnectivityError(err)) {
          app.isOffline = true;
          break;
        }
        const isIdempotent404 = err?.status === 404 && (item.kind === "complete_task" || item.kind === "delete_task" || item.kind === "delete_project" || item.kind === "resolve_dep");
        app.outbox.shift();
        saveOutbox();
        if (!isIdempotent404) {
          try {
            const prev = JSON.parse(localStorage.getItem("hh_outbox_failed_v1") || "[]");
            const failedList = Array.isArray(prev) ? prev : [];
            failedList.push({ item, error: err?.message || "Sync failed", failedAt: (/* @__PURE__ */ new Date()).toISOString() });
            localStorage.setItem("hh_outbox_failed_v1", JSON.stringify(failedList.slice(-20)));
          } catch {
          }
          toast(`Offline edit failed to sync: ${err?.message || "server error"}`);
        }
      }
    }
    app.isSyncing = false;
    if (app.outbox.length === 0) app.isOffline = false;
    updateConnectionUI();
    if (syncedAny) {
      toast("Synced queued offline changes!");
    }
    return syncedAny;
  }
  function applyOutboxToView(projects, nextActions, blockedTasks, completedTasks = []) {
    let projList = projects.map((p) => ({ ...p }));
    let nextList = nextActions.map((t) => ({ ...t }));
    let blockedList = blockedTasks.map((t) => ({ ...t, blockers: [...t.blockers || []] }));
    let doneList = completedTasks.map((t) => ({ ...t }));
    for (const item of app.outbox) {
      const p = item.payload || {};
      if (item.kind === "create_project") {
        projList.unshift({
          id: item.id,
          title: String(p.title || ""),
          description: String(p.description || ""),
          scope: String(p.scope || p.actor || "Shared"),
          status: "active",
          priority: String(p.priority || "medium"),
          metadata: p.metadata || {},
          created_at: "",
          updated_at: "",
          deleted_at: null,
          _queued: true
        });
      } else if (item.kind === "create_task") {
        const proj = projList.find((pr) => pr.id === p.project_id);
        const ownPrio = String(p.priority || "inherit");
        const effPrio = ownPrio === "inherit" ? proj ? proj.priority || "medium" : "medium" : ownPrio;
        nextList.unshift({
          id: item.id,
          title: String(p.title || ""),
          description: String(p.description || ""),
          scope: String(p.scope || p.actor || "Shared"),
          status: "todo",
          project_id: p.project_id || null,
          project_title: proj ? proj.title : null,
          priority: ownPrio,
          effective_priority: effPrio,
          due_escalated: false,
          due_at: p.due_at || null,
          defer_until: p.defer_until || null,
          recurrence: p.recurrence || null,
          remind_at: p.remind_at || null,
          reminded_at: null,
          due_reminded_at: null,
          last_completed_at: null,
          can_undo_roll: false,
          tags: [],
          metadata: p.metadata || {},
          created_at: "",
          updated_at: "",
          completed_at: null,
          deleted_at: null,
          unblocks_count: 0,
          _queued: true
        });
      } else if (item.kind === "complete_task") {
        const found = nextList.find((t) => t.id === item.taskId);
        nextList = nextList.filter((t) => t.id !== item.taskId);
        if (found) doneList.unshift({ ...found, status: "done", _queued: true });
      } else if (item.kind === "reopen_task") {
        const found = doneList.find((t) => t.id === item.taskId);
        doneList = doneList.filter((t) => t.id !== item.taskId);
        if (found) nextList.unshift({ ...found, status: "todo", _queued: true });
      } else if (item.kind === "resolve_dep") {
        blockedList = blockedList.map((t) => ({ ...t, blockers: (t.blockers || []).filter((b) => b.id !== item.depId) })).filter((t) => (t.blockers || []).length > 0);
      } else if (item.kind === "move_project") {
        projList = projList.map(
          (pr) => pr.id === item.projectId ? { ...pr, scope: String(p.new_scope || pr.scope), _queued: true } : pr
        );
      } else if (item.kind === "update_project") {
        projList = projList.map(
          (pr) => pr.id === item.projectId ? {
            ...pr,
            title: p.title ?? pr.title,
            description: p.description ?? pr.description,
            status: String(p.status || pr.status),
            priority: String(p.priority || pr.priority),
            metadata: { ...pr.metadata || {}, ...p.metadata || {} },
            _queued: true
          } : pr
        );
        if (p.status && p.status !== "active") {
          nextList = nextList.filter((t) => t.project_id !== item.projectId);
        }
      } else if (item.kind === "update_task") {
        const patchTask = (t) => t.id === item.taskId ? {
          ...t,
          title: p.title ?? t.title,
          description: p.description ?? t.description,
          project_id: p.clear_project ? null : p.project_id ?? t.project_id,
          project_title: p.clear_project ? null : p.project_id ? projList.find((pr) => pr.id === p.project_id)?.title || t.project_title : t.project_title,
          scope: String(p.scope || t.scope),
          priority: String(p.priority || t.priority),
          due_at: p.clear_due_at ? null : p.due_at ?? t.due_at,
          defer_until: p.clear_defer_until ? null : p.defer_until ?? t.defer_until,
          recurrence: p.clear_recurrence ? null : p.recurrence !== void 0 ? p.recurrence : t.recurrence,
          remind_at: p.clear_remind_at ? null : p.remind_at !== void 0 ? p.remind_at : t.remind_at,
          reminded_at: p.clear_remind_at || p.remind_at ? null : t.reminded_at,
          metadata: { ...t.metadata || {}, ...p.metadata || {} },
          _queued: true
        } : t;
        nextList = nextList.map(patchTask);
        blockedList = blockedList.map(patchTask);
      } else if (item.kind === "delete_task") {
        nextList = nextList.filter((t) => t.id !== item.taskId);
        blockedList = blockedList.filter((t) => t.id !== item.taskId);
      } else if (item.kind === "delete_project") {
        projList = projList.filter((pr) => pr.id !== item.projectId);
        if (item.deleteTasks) {
          nextList = nextList.filter((t) => t.project_id !== item.projectId);
          blockedList = blockedList.filter((t) => t.project_id !== item.projectId);
        } else {
          const unlink = (t) => t.project_id === item.projectId ? { ...t, project_id: null, project_title: null } : t;
          nextList = nextList.map(unlink);
          blockedList = blockedList.map(unlink);
        }
      }
    }
    return { projList, nextList, blockedList, doneList };
  }

  // src/household/static/ui/ts/state.ts
  var CACHE_KEY = "hh_cache_v1";
  var OUTBOX_KEY = "hh_outbox_v1";
  var AGENT_OUTBOX_KEY = "hh_agent_outbox_v1";
  var CONFIG_KEY = "hh_config_v1";
  var PLACE_SHOW_ALL_KEY = "hh_place_show_all_v1";
  var PERSONAL_ONLY_KEY = "hh_personal_only_v1";
  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }
  function defaultFilterState() {
    return {
      open: false,
      projectId: null,
      tags: [],
      query: "",
      includeDone: false,
      blockedOnly: false,
      upcoming: false,
      showLater: false,
      scope: null
    };
  }
  var initialConfig = loadJson(CONFIG_KEY, {
    members: [],
    shared_scope: "Shared",
    scopes: ["Shared"],
    admin: ""
  });
  var initialOutbox = loadJson(OUTBOX_KEY, []);
  var initialAgentOutbox = loadJson(AGENT_OUTBOX_KEY, []);
  if (initialOutbox.some((item) => item && item.kind === "agent_message")) {
    const legacyAgent = initialOutbox.filter(
      (item) => Boolean(item && item.kind === "agent_message")
    );
    initialOutbox = initialOutbox.filter((item) => !item || item.kind !== "agent_message");
    initialAgentOutbox = [...initialAgentOutbox, ...legacyAgent];
    try {
      localStorage.setItem(OUTBOX_KEY, JSON.stringify(initialOutbox));
      localStorage.setItem(AGENT_OUTBOX_KEY, JSON.stringify(initialAgentOutbox));
    } catch {
    }
  }
  var app = {
    householdConfig: initialConfig,
    activeUser: localStorage.getItem("hh_active_user") || Array.isArray(initialConfig.members) && initialConfig.members[0] || "",
    activeTab: "next",
    compactMode: localStorage.getItem("hh_compact_mode") === "true",
    showIds: localStorage.getItem("hh_show_ids") === "true",
    placeShowAll: localStorage.getItem(PLACE_SHOW_ALL_KEY) === "true",
    personalOnly: localStorage.getItem(PERSONAL_ONLY_KEY) === "true",
    theme: localStorage.getItem("hh_theme") || "linen",
    mode: localStorage.getItem("hh_mode") || "auto",
    filterState: defaultFilterState(),
    isOffline: false,
    isSyncing: false,
    isAgentSyncing: false,
    agentStatus: "ok",
    agentLastError: "",
    stateCache: loadJson(CACHE_KEY, {
      projects: [],
      allTasks: [],
      nextActions: [],
      blockedTasks: [],
      completedTasks: [],
      presence: [],
      lastSyncedAt: null
    }),
    outbox: initialOutbox,
    agentOutbox: initialAgentOutbox,
    chatHistory: loadJson("hh_chat_v1", {})
  };
  function getConfiguredMembers() {
    return Array.isArray(app.householdConfig.members) ? app.householdConfig.members : [];
  }
  function getConfiguredScopes() {
    return Array.isArray(app.householdConfig.scopes) && app.householdConfig.scopes.length ? app.householdConfig.scopes : [...getConfiguredMembers(), "Shared"];
  }
  function getSharedScopeName() {
    return "Shared";
  }
  function getConfiguredPlaces() {
    const raw = app.householdConfig.places;
    if (Array.isArray(raw) && raw.length) {
      return raw;
    }
    return [{ slug: "home", label: "Home" }];
  }
  function placeLabel(slug) {
    if (!slug) return "Anywhere";
    const match = getConfiguredPlaces().find((p) => p.slug === slug);
    return match ? match.label : slug.charAt(0).toUpperCase() + slug.slice(1).replace(/-/g, " ");
  }
  function getViewerPresence(placeSlug) {
    const rows = app.stateCache.presence || [];
    const viewer = (app.activeUser || "").toLowerCase();
    return rows.find((r) => r.member.toLowerCase() === viewer && r.place === placeSlug) || null;
  }
  function scopeOptionsHtml(selectedScope) {
    const scopes = getConfiguredScopes().slice();
    if (selectedScope && !scopes.some((s) => s.toLowerCase() === selectedScope.toLowerCase())) {
      scopes.push(selectedScope);
    }
    return scopes.map(
      (s) => `<option value="${escapeHtml(s)}" ${selectedScope && s.toLowerCase() === selectedScope.toLowerCase() ? "selected" : ""}>${escapeHtml(s)}</option>`
    ).join("");
  }
  function isFeatureEnabled(name) {
    const feats = app.householdConfig && app.householdConfig.features;
    if (!feats || typeof feats[name] !== "boolean") return true;
    return feats[name] !== false;
  }
  function applyFeatureFlags() {
    const agentOn = isFeatureEnabled("agent");
    const gmailOn = isFeatureEnabled("gmail");
    const presenceOn = isFeatureEnabled("presence");
    const pushOn = isFeatureEnabled("push");
    const setVisible = (id, show) => {
      const el = maybeById(id);
      if (el) el.style.display = show ? "" : "none";
    };
    setVisible("chat-btn", agentOn);
    setVisible("b-email-ask-agent-btn", agentOn && gmailOn);
    const emailBlockerTab = document.querySelector('#b-type-seg .detail-tab[data-btype="email"]');
    if (emailBlockerTab) emailBlockerTab.style.display = gmailOn ? "" : "none";
    const bTypeSeg = maybeById("b-type-seg");
    if (bTypeSeg) bTypeSeg.style.gridTemplateColumns = gmailOn ? "repeat(3, 1fr)" : "repeat(2, 1fr)";
    if (!gmailOn) {
      setVisible("b-email-wrap", false);
      const bTypeInp = maybeById("b-type");
      if (bTypeInp && bTypeInp.value === "email") {
        bTypeInp.value = "task";
        setVisible("b-task-wrap", true);
        document.querySelectorAll("#b-type-seg .detail-tab").forEach((btn) => {
          btn.classList.toggle("active", btn.dataset.btype === "task");
        });
      }
      const testRes = maybeById("b-email-test-result");
      if (testRes) testRes.style.display = "none";
    }
    setVisible("prefs-places-group", presenceOn);
    setVisible("dp-place-wrap", presenceOn);
    setVisible("d-place-wrap", presenceOn);
    setVisible("d-remind-wrap", pushOn);
    const alertsTab = document.querySelector('.prefs-tabs .detail-tab[data-ptab="alerts"]');
    if (alertsTab) alertsTab.style.display = pushOn ? "" : "none";
    const prefsTabs = document.querySelector(".prefs-tabs");
    if (prefsTabs) prefsTabs.style.gridTemplateColumns = pushOn ? "repeat(4, 1fr)" : "repeat(3, 1fr)";
    if (!pushOn && alertsTab?.classList.contains("active")) {
      const generalTab = document.querySelector('.prefs-tabs .detail-tab[data-ptab="general"]');
      if (generalTab) generalTab.click();
    }
  }
  function applyHouseholdConfig() {
    applyFeatureFlags();
    const members = getConfiguredMembers();
    if (!members.length) return;
    const userField = maybeById("prefs-user-field");
    const userToggle = maybeById("prefs-user-toggle");
    if (userField) userField.style.display = members.length > 1 ? "" : "none";
    if (userToggle) {
      userToggle.innerHTML = members.map(
        (m) => `<button type="button" data-action="set-active-user" data-member="${escapeHtml(m)}">${escapeHtml(m)}</button>`
      ).join("");
    }
    const dScope = maybeSelectEl("d-scope");
    if (dScope) {
      const cur = dScope.value;
      dScope.innerHTML = scopeOptionsHtml(cur || app.activeUser);
    }
    const dpScope = maybeSelectEl("dp-scope");
    if (dpScope) {
      const cur = dpScope.value;
      dpScope.innerHTML = scopeOptionsHtml(cur || app.activeUser);
    }
    if (!members.some((m) => m.toLowerCase() === (app.activeUser || "").toLowerCase())) {
      app.activeUser = members[0];
      localStorage.setItem("hh_active_user", app.activeUser);
    }
    document.querySelectorAll("#prefs-user-toggle button").forEach((btn) => {
      btn.classList.toggle("active", (btn.dataset.member || "").toLowerCase() === app.activeUser.toLowerCase());
    });
    const hdrUser = maybeById("header-user-label");
    if (hdrUser) hdrUser.textContent = app.activeUser || "Household";
  }
  async function loadHouseholdConfig() {
    try {
      const cfg = await api("/api/config");
      if (cfg && Array.isArray(cfg.members) && cfg.members.length) {
        app.householdConfig = cfg;
        localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
        applyHouseholdConfig();
        render();
      }
    } catch {
    }
  }
  function hasActiveFilter() {
    return Boolean(
      app.filterState.projectId || app.filterState.tags.length || app.filterState.query.trim() || app.filterState.upcoming || app.filterState.blockedOnly || app.filterState.includeDone || app.filterState.scope
    );
  }
  function saveChatHistory() {
    try {
      localStorage.setItem("hh_chat_v1", JSON.stringify(app.chatHistory));
    } catch {
    }
  }
  function appendChatMessage(user, role, text, id) {
    if (!app.chatHistory[user]) app.chatHistory[user] = [];
    const entry = { role, text, ts: (/* @__PURE__ */ new Date()).toISOString() };
    if (id) entry.id = id;
    app.chatHistory[user].push(entry);
    if (app.chatHistory[user].length > 60) app.chatHistory[user] = app.chatHistory[user].slice(-60);
    saveChatHistory();
    renderChatMessages();
  }
  function renderChatMessages() {
    const box = maybeById("chat-messages");
    if (!box) return;
    const rawMsgs = app.chatHistory[app.activeUser] || [];
    const msgs = rawMsgs.filter(
      (m) => Boolean(m && typeof m === "object" && typeof m.role === "string" && typeof m.text === "string")
    );
    if (msgs.length !== rawMsgs.length) {
      app.chatHistory[app.activeUser] = msgs;
      saveChatHistory();
    }
    const label = maybeById("chat-session-label");
    if (label) label.textContent = `${app.activeUser}'s session`;
    if (!msgs.length) {
      box.innerHTML = `<div class="empty">Start a conversation with the Agent as ${escapeHtml(app.activeUser)}.<br/>Your session stays active even when you close this screen.</div>`;
      return;
    }
    box.innerHTML = msgs.map((m) => {
      if (m.role === "agent") {
        return `<div class="chat-bubble agent md-content">${renderMarkdown(m.text)}</div>`;
      }
      return `<div class="chat-bubble ${escapeHtml(m.role)}">${escapeHtml(m.text)}</div>`;
    }).join("");
    box.scrollTop = box.scrollHeight;
  }
  function openChatSheet() {
    renderChatMessages();
    maybeById("chat-sheet")?.classList.add("open");
    const inp = maybeById("chat-input");
    if (inp) inp.focus();
    setTimeout(() => {
      const box = maybeById("chat-messages");
      if (box) box.scrollTop = box.scrollHeight;
      if (inp) inp.focus();
    }, 30);
  }
  function closeChatSheet() {
    maybeById("chat-sheet")?.classList.remove("open");
  }
  async function clearChatDisplay() {
    app.chatHistory[app.activeUser] = [];
    saveChatHistory();
    renderChatMessages();
    try {
      await api(
        "/api/agent/reset",
        {
          method: "POST",
          body: JSON.stringify({ sender: app.activeUser })
        },
        15e3
      );
      toast(`Cleared chat & reset ${app.activeUser}'s Agent session`);
    } catch (rawErr) {
      const err = rawErr;
      if (err && err.isNetworkError) {
        toast("Cleared local chat (offline \u2014 session will reset when online)");
      } else {
        toast(`Cleared local chat (session reset warning: ${err?.message || "unknown error"})`);
      }
    }
  }
  function saveCache() {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(app.stateCache));
    } catch {
    }
  }
  function saveOutbox() {
    try {
      localStorage.setItem(OUTBOX_KEY, JSON.stringify(app.outbox));
    } catch {
    }
    updateConnectionUI();
  }
  function saveAgentOutbox() {
    try {
      localStorage.setItem(AGENT_OUTBOX_KEY, JSON.stringify(app.agentOutbox));
    } catch {
    }
    updateConnectionUI();
  }
  var toastTimer = null;
  var toastActionHandler = null;
  function runToastAction() {
    const fn = toastActionHandler;
    toastActionHandler = null;
    const el = maybeById("toast");
    if (el) el.classList.remove("show", "has-action");
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (typeof fn === "function") fn();
  }
  function toast(msg, opts = null) {
    const el = maybeById("toast");
    if (!el) return;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    toastActionHandler = opts && typeof opts.onAction === "function" ? opts.onAction : null;
    if (opts && opts.actionLabel && toastActionHandler) {
      el.innerHTML = `<span>${escapeHtml(msg)}</span><button type="button" class="toast-action-btn" data-action="run-toast-action">${escapeHtml(opts.actionLabel)}</button>`;
      el.classList.add("has-action");
    } else {
      el.textContent = msg;
      el.classList.remove("has-action");
    }
    el.classList.add("show");
    const dur = opts && opts.duration || (toastActionHandler ? 4500 : 2800);
    toastTimer = setTimeout(() => {
      el.classList.remove("show", "has-action");
      toastActionHandler = null;
      toastTimer = null;
    }, dur);
  }

  // src/household/static/ui/ts/render.ts
  function sortBlockedTasks(tasks) {
    const blockerKey = (t) => {
      const active = (t.blockers || []).filter((b) => !b.is_satisfied && b.status !== "satisfied");
      const list = active.length ? active : t.blockers || [];
      let hasTask = false;
      let hasEmail = false;
      let latestUnlock = "";
      for (const b of list) {
        const dt = String(b.dep_type || "").toLowerCase();
        if (dt === "task") {
          hasTask = true;
        } else if (dt === "email" || dt === "external") {
          hasEmail = true;
        } else if (dt === "date" || dt === "defer") {
          const u = String(b.unlock_at || "").trim();
          if (u && (!latestUnlock || u > latestUnlock)) {
            latestUnlock = u;
          }
        }
      }
      if (hasTask) return { rank: 0, unlockKey: "" };
      if (hasEmail) return { rank: 1, unlockKey: "" };
      if (latestUnlock) return { rank: 2, unlockKey: latestUnlock };
      return { rank: 3, unlockKey: "" };
    };
    return tasks.map((task, idx) => ({ task, idx, key: blockerKey(task) })).sort((a, b) => {
      if (a.key.rank !== b.key.rank) return a.key.rank - b.key.rank;
      if (a.key.rank === 2 && a.key.unlockKey !== b.key.unlockKey) {
        return a.key.unlockKey.localeCompare(b.key.unlockKey);
      }
      return a.idx - b.idx;
    }).map((entry) => entry.task);
  }
  function render() {
    const content = byId("content");
    const { projList, nextList, blockedList, doneList } = applyOutboxToView(
      app.stateCache.projects || [],
      app.stateCache.nextActions || [],
      app.stateCache.blockedTasks || [],
      app.stateCache.completedTasks || []
    );
    const matchScope = (item) => {
      const s = (item.scope || "").toLowerCase();
      const me = app.activeUser.toLowerCase();
      if (app.personalOnly) return s === me;
      return s === me || s === "shared";
    };
    const isSharedScope = (item) => (item.scope || "").toLowerCase() === "shared";
    function syncScopeFilterBanner(hiddenCount, noun) {
      const banner = maybeById("scope-filter-banner");
      const textEl = maybeById("scope-filter-text");
      if (!banner || !textEl) return;
      if (!app.personalOnly || hiddenCount <= 0) {
        banner.style.display = "none";
        return;
      }
      banner.style.display = "block";
      textEl.textContent = `${hiddenCount} shared ${noun}${hiddenCount === 1 ? "" : "s"} hidden`;
    }
    function placeBadge(slug) {
      if (!slug) return "";
      return `<span class="badge badge-neutral" title="Place requirement">\u{1F4CD} ${escapeHtml(placeLabel(slug))}</span>`;
    }
    function isTaskAway(t) {
      const req = t.effective_place || null;
      if (!req) return false;
      const entry = getViewerPresence(req);
      if (!entry) return false;
      return !entry.present;
    }
    function isTaskHiddenByPlace(t) {
      return !app.placeShowAll && isTaskAway(t);
    }
    function syncPlaceFilterBanner(awayCount) {
      const banner = maybeById("place-filter-banner");
      const textEl = maybeById("place-filter-text");
      const btnEl = maybeById("place-filter-toggle-btn");
      if (!banner || !textEl || !btnEl) return;
      if (awayCount <= 0) {
        banner.style.display = "none";
        return;
      }
      banner.style.display = "block";
      if (app.placeShowAll) {
        textEl.textContent = `Showing ${awayCount} away task${awayCount === 1 ? "" : "s"}`;
        btnEl.textContent = "Hide";
      } else {
        textEl.textContent = `${awayCount} away task${awayCount === 1 ? "" : "s"} hidden`;
        btnEl.textContent = "Show all";
      }
    }
    function renderTaskCard(t, state, { hideProject = false } = {}) {
      const titleHtml = highlightSearchText(t.title, activeSearchTerms);
      const matchSnippet = activeSearchTerms.length ? taskSearchSnippets.get(t.id) || "" : "";
      if (state === "done") {
        return `
        <div class="card">
          <div class="card-body" data-action="open-detail" data-kind="task" data-id="${escapeHtml(t.id)}">
            <div class="card-title" style="text-decoration:line-through;color:var(--muted);">${titleHtml}${idTag(t.id)}${sharedTitleIcon(t.scope)}</div>
            ${matchSnippet ? `<div class="card-desc">${highlightSearchText(matchSnippet, activeSearchTerms)}</div>` : ""}
            <div class="meta-row">
              ${otherScopeBadge(t.scope)}
              ${!hideProject && t.project_title ? `<span class="badge badge-neutral">${escapeHtml(t.project_title)}</span>` : ""}
              ${t.completed_at ? `<span class="badge badge-neutral">Done ${escapeHtml(t.completed_at.slice(0, 10))}</span>` : ""}
              ${repeatBadge(t.recurrence)}
              ${tagBadgesHtml(t)}
              ${t._queued ? `<span class="badge badge-queued">Queued</span>` : ""}
            </div>
          </div>
          ${t._queued ? "" : `<button type="button" class="check-btn is-done" data-action="reopen-task" data-id="${escapeHtml(t.id)}" aria-label="Reopen task" title="Reopen task" aria-pressed="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg></button>`}
        </div>
      `;
      }
      if (state === "blocked") {
        return `
        <div class="card ${cardPriorityClass(t.effective_priority)}">
          <div class="card-body" data-action="open-detail" data-kind="task" data-id="${escapeHtml(t.id)}">
            <div class="card-title">${titleHtml}${idTag(t.id)}${sharedTitleIcon(t.scope)}${checklistBadge(t.metadata, "compact-only")}${unblocksBadge(t.unblocks_count, t.id)}</div>
            ${matchSnippet ? `<div class="card-desc">${highlightSearchText(matchSnippet, activeSearchTerms)}</div>` : ""}
            <div class="meta-row">
              ${priorityBadge(t.effective_priority, t.due_escalated)}
              ${placeBadge(t.effective_place)}
              ${otherScopeBadge(t.scope)}
              ${!hideProject && t.project_title ? `<span class="badge badge-neutral">${escapeHtml(t.project_title)}</span>` : ""}
              ${t.due_at ? `<span class="badge badge-due">Due ${escapeHtml(t.due_at)}</span>` : ""}
              ${constraintWarningBadge(t.constraint_warnings)}
              ${checklistBadge(t.metadata)}
              ${reminderBadge(t.remind_at, t.reminded_at)}
              ${repeatBadge(t.recurrence)}
              ${t.metadata && t.metadata.notes ? `<span class="badge badge-notes">Notes</span>` : ""}
              ${tagBadgesHtml(t)}
            </div>
            <div class="blocker-list">
              ${(t.blockers || []).map(
          (b) => `
                <div class="blocker-item">
                  <span>${blockerTypeIcon(b.dep_type)}${idTag(b.id)} ${blockerLabelHtml(b, true)}${blockerStateNoteHtml(b)}</span>
                  ${blockerDeadEndWaiveBtn(b)}
                </div>
              `
        ).join("")}
            </div>
          </div>
        </div>
      `;
      }
      if (state === "on_hold") {
        const previewText2 = notesPreviewLine(t.metadata?.notes, t.description);
        const descText2 = matchSnippet || previewText2;
        return `
        <div class="card ${cardPriorityClass(t.effective_priority)}">
          <div class="card-body" data-action="open-detail" data-kind="task" data-id="${escapeHtml(t.id)}">
            <div class="card-title">${titleHtml}${idTag(t.id)}${sharedTitleIcon(t.scope)}${checklistBadge(t.metadata, "compact-only")}${unblocksBadge(t.unblocks_count, t.id)}</div>
            ${descText2 ? `<div class="card-desc">${highlightSearchText(descText2, activeSearchTerms)}</div>` : ""}
            <div class="meta-row">
              <span class="badge badge-neutral">On hold</span>
              ${priorityBadge(t.effective_priority, t.due_escalated)}
              ${placeBadge(t.effective_place)}
              ${otherScopeBadge(t.scope)}
              ${!hideProject && t.project_title ? `<span class="badge badge-neutral">${escapeHtml(t.project_title)}</span>` : ""}
              ${t.due_at ? `<span class="badge badge-due">Due ${escapeHtml(t.due_at)}</span>` : ""}
              ${constraintWarningBadge(t.constraint_warnings)}
              ${checklistBadge(t.metadata)}
              ${reminderBadge(t.remind_at, t.reminded_at)}
              ${repeatBadge(t.recurrence)}
              ${t.metadata && t.metadata.notes ? `<span class="badge badge-notes">Notes</span>` : ""}
              ${tagBadgesHtml(t)}
              ${t._queued ? `<span class="badge badge-queued">Queued</span>` : ""}
            </div>
          </div>
        </div>
      `;
      }
      const previewText = notesPreviewLine(t.metadata?.notes, t.description);
      const descText = matchSnippet || previewText;
      return `
      <div class="card ${cardPriorityClass(t.effective_priority)}">
        <div class="card-body" data-action="open-detail" data-kind="task" data-id="${escapeHtml(t.id)}">
          <div class="card-title">${titleHtml}${idTag(t.id)}${sharedTitleIcon(t.scope)}${checklistBadge(t.metadata, "compact-only")}${unblocksBadge(t.unblocks_count, t.id)}</div>
          ${descText ? `<div class="card-desc">${highlightSearchText(descText, activeSearchTerms)}</div>` : ""}
          <div class="meta-row">
            ${priorityBadge(t.effective_priority, t.due_escalated)}
            ${placeBadge(t.effective_place)}
            ${otherScopeBadge(t.scope)}
            ${!hideProject && t.project_title ? `<span class="badge badge-neutral">${escapeHtml(t.project_title)}</span>` : ""}
            ${t.due_at ? `<span class="badge badge-due">Due ${escapeHtml(t.due_at)}</span>` : ""}
            ${constraintWarningBadge(t.constraint_warnings)}
            ${checklistBadge(t.metadata)}
            ${reminderBadge(t.remind_at, t.reminded_at)}
            ${repeatBadge(t.recurrence)}
            ${t.metadata && t.metadata.notes ? `<span class="badge badge-notes">Notes</span>` : ""}
            ${tagBadgesHtml(t)}
            ${t._queued ? `<span class="badge badge-queued">Queued</span>` : ""}
          </div>
        </div>
        ${t._queued ? "" : `<button type="button" class="check-btn" data-action="complete-task" data-id="${escapeHtml(t.id)}" aria-label="Mark done" title="Mark done" aria-pressed="false"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg></button>`}
      </div>
    `;
    }
    function renderGroupedTaskList({
      next = [],
      blocked = [],
      onHold = [],
      done = [],
      hideProject = false,
      emptyText = "No tasks."
    }) {
      const groups = [
        { title: "Next", state: "next", items: next },
        { title: "Blocked", state: "blocked", items: sortBlockedTasks(blocked) },
        { title: "On Hold", state: "on_hold", items: onHold },
        { title: "Completed", state: "done", items: done }
      ].filter((g) => g.items.length > 0);
      if (!groups.length) {
        return `<div class="empty">${emptyText}</div>`;
      }
      if (groups.length === 1) {
        const g = groups[0];
        return g.items.map((t) => renderTaskCard(t, g.state, { hideProject })).join("");
      }
      return groups.map(
        (g) => `<div class="proj-section-title">${g.title} (${g.items.length})</div>` + g.items.map((t) => renderTaskCard(t, g.state, { hideProject })).join("")
      ).join("");
    }
    function renderUpcomingTaskList({
      next = [],
      blocked = [],
      done = [],
      hideProject = false
    }) {
      const now = /* @__PURE__ */ new Date();
      const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const todayYear = now.getFullYear();
      const prioRank = { high: 0, medium: 1, low: 2 };
      const stateRank = { next: 0, blocked: 1, on_hold: 2, done: 3 };
      const parseDue = (raw) => {
        if (!raw) return null;
        const ymd = String(raw).trim().slice(0, 10);
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
        if (!m) return null;
        const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        const dayDiff = Math.round((dt.getTime() - todayStart.getTime()) / 864e5);
        return { ymd, dt, dayDiff };
      };
      const entries = [];
      const buckets = [
        ["next", next],
        ["blocked", blocked],
        ["done", done]
      ];
      for (const [state, list] of buckets) {
        for (const t of list) {
          const due = parseDue(t.due_at);
          if (!due) continue;
          entries.push({ task: t, state, due });
        }
      }
      const sortEntries = (arr) => arr.sort((a, b) => {
        if (a.due.ymd !== b.due.ymd) return a.due.ymd.localeCompare(b.due.ymd);
        if (stateRank[a.state] !== stateRank[b.state]) return stateRank[a.state] - stateRank[b.state];
        const pa = prioRank[a.task.effective_priority || a.task.priority || "medium"] ?? 1;
        const pb = prioRank[b.task.effective_priority || b.task.priority || "medium"] ?? 1;
        if (pa !== pb) return pa - pb;
        const wa = a.task.priority_warning ? 0 : 1;
        const wb = b.task.priority_warning ? 0 : 1;
        if (wa !== wb) return wa - wb;
        return (a.task.title || "").localeCompare(b.task.title || "");
      });
      const fmtDayLabel = (due) => {
        if (due.dayDiff === 0) return "Today";
        if (due.dayDiff === 1) return "Tomorrow";
        const opts = due.dt.getFullYear() === todayYear ? { weekday: "short", month: "short", day: "numeric" } : { weekday: "short", month: "short", day: "numeric", year: "numeric" };
        return due.dt.toLocaleDateString(void 0, opts);
      };
      const groupByDay = (list) => {
        const map = /* @__PURE__ */ new Map();
        for (const entry of sortEntries(list)) {
          let bucket = map.get(entry.due.ymd);
          if (!bucket) {
            bucket = { label: fmtDayLabel(entry.due), items: [] };
            map.set(entry.due.ymd, bucket);
          }
          bucket.items.push(entry);
        }
        return Array.from(map.values());
      };
      const overdue = sortEntries(entries.filter((e) => e.due.dayDiff < 0));
      const within7 = entries.filter((e) => e.due.dayDiff >= 0 && e.due.dayDiff <= 7);
      const later = entries.filter((e) => e.due.dayDiff > 7);
      const sections = [];
      if (overdue.length) {
        sections.push(
          `<div class="proj-section-title overdue">Overdue (${overdue.length})</div>` + overdue.map((e) => renderTaskCard(e.task, e.state, { hideProject })).join("")
        );
      }
      for (const g of groupByDay(within7)) {
        sections.push(
          `<div class="proj-section-title">${escapeHtml(g.label)} (${g.items.length})</div>` + g.items.map((e) => renderTaskCard(e.task, e.state, { hideProject })).join("")
        );
      }
      let html = sections.length ? sections.join("") : `<div class="empty">Nothing due in the next 7 days.</div>`;
      if (later.length) {
        const caret = app.filterState.showLater ? "\u25BE" : "\u25B8";
        html += `<button type="button" class="later-toggle-btn" data-action="toggle-filter-show-later">${caret} Later (${later.length})</button>`;
        if (app.filterState.showLater) {
          html += groupByDay(later).map(
            (g) => `<div class="proj-section-title">${escapeHtml(g.label)} (${g.items.length})</div>` + g.items.map((e) => renderTaskCard(e.task, e.state, { hideProject })).join("")
          ).join("");
        }
      }
      return html;
    }
    const rawQuery = app.filterState.query.trim();
    const rawTokens = rawQuery.toLowerCase().split(/\s+/).filter(Boolean);
    const searchGroups = parseSearchQuery(rawQuery);
    const activeSearchTerms = flattenSearchTerms(searchGroups);
    const taskSearchSnippets = /* @__PURE__ */ new Map();
    const activeProj = app.filterState.projectId ? projList.find((p) => p.id === app.filterState.projectId) || null : null;
    if (app.filterState.projectId && !activeProj) {
      app.filterState.projectId = null;
      replaceNavState();
    }
    const matchSearchScope = (item) => {
      const selected = app.filterState.scope;
      if (selected) {
        return (item.scope || "").toLowerCase() === selected.toLowerCase();
      }
      if (searchGroups.length > 0) return true;
      if (!activeProj) return matchScope(item);
      return !app.personalOnly || matchScope(item);
    };
    const taskMatches = (t) => {
      if (!matchSearchScope(t)) return false;
      if (activeProj && t.project_id !== activeProj.id) return false;
      if (app.filterState.tags.length) {
        const tTags = getTaskTags(t);
        if (!app.filterState.tags.every((slug) => tTags.includes(slug))) return false;
      }
      if (searchGroups.length) {
        const notes = t.metadata && t.metadata.notes || "";
        const blockerText = (t.blockers || []).map((b) => b.description || "").join(" ");
        const tagText = getTaskTags(t).map((x) => `#${x}`).join(" ");
        const res = scoreItemSearch(searchGroups, [
          { text: t.id, weight: 120, isTitle: true, isId: true },
          { text: t.title, weight: 100, isTitle: true },
          { text: tagText, weight: 95, isTitle: false },
          { text: t.project_title || "", weight: 45, isTitle: false },
          { text: t.description, weight: 50, isTitle: false },
          { text: notes, weight: 35, isTitle: false },
          { text: blockerText, weight: 30, isTitle: false }
        ]);
        if (!res) return false;
        if (res.snippet) taskSearchSnippets.set(t.id, res.snippet);
      }
      return true;
    };
    const baseBlockedPool = activeProj ? (app.stateCache.allTasks || []).filter(
      (t) => (t.status === "todo" || t.status === "in_progress") && (t.blockers || []).length > 0 && taskMatches(t)
    ) : blockedList.filter(taskMatches);
    const baseDonePool = doneList.filter(taskMatches);
    const visibleBlockedCount = baseBlockedPool.length;
    const visibleDoneCount = baseDonePool.length;
    const inViewScope = (t) => activeProj ? t.project_id === activeProj.id && (!app.personalOnly || matchScope(t)) : matchScope(t);
    const tagPool = app.filterState.includeDone ? doneList.filter(inViewScope) : app.filterState.blockedOnly ? activeProj ? (app.stateCache.allTasks || []).filter(
      (t) => t.project_id === activeProj.id && (t.status === "todo" || t.status === "in_progress") && (t.blockers || []).length > 0 && (!app.personalOnly || matchScope(t))
    ) : blockedList.filter(matchScope) : activeProj ? (app.stateCache.allTasks || []).filter(
      (t) => t.project_id === activeProj.id && (t.status === "todo" || t.status === "in_progress") && (!app.personalOnly || matchScope(t))
    ) : app.filterState.upcoming ? [...nextList.filter(matchScope), ...blockedList.filter(matchScope)] : nextList.filter(matchScope);
    const viewTags = collectTagsFromTasks(tagPool);
    syncFilterBarUI(projList, visibleBlockedCount, visibleDoneCount, viewTags);
    if (hasActiveFilter()) {
      if (!app.filterState.projectId && !app.filterState.tags.length && !app.filterState.upcoming && !app.filterState.blockedOnly && !app.filterState.includeDone && rawTokens.length === 1 && rawTokens[0] === "#") {
      } else {
        const proj = activeProj;
        const allSource = proj ? app.stateCache.allTasks || [] : [];
        const fNext = app.filterState.includeDone || app.filterState.blockedOnly ? [] : proj ? allSource.filter(
          (t) => (t.status === "todo" || t.status === "in_progress") && !(t.blockers || []).length && taskMatches(t)
        ) : nextList.filter(taskMatches);
        const fBlocked = app.filterState.includeDone ? [] : baseBlockedPool;
        const fOnHold = app.filterState.includeDone || app.filterState.blockedOnly ? [] : proj ? allSource.filter((t) => t.status === "on_hold" && taskMatches(t)) : (app.stateCache.allTasks || []).filter(
          (t) => t.status !== "done" && t.status !== "cancelled" && (t.status === "on_hold" || t.effective_status === "on_hold") && taskMatches(t)
        );
        const fDone = app.filterState.includeDone ? baseDonePool : [];
        let matchingProjHtml = "";
        if (!proj && !app.filterState.tags.length && !app.filterState.upcoming && !app.filterState.blockedOnly && !app.filterState.includeDone && searchGroups.length) {
          const projSnippets = /* @__PURE__ */ new Map();
          const matchedProjs = projList.filter((p) => {
            if (!matchSearchScope(p)) return false;
            const notes = p.metadata && p.metadata.notes || "";
            const res = scoreItemSearch(searchGroups, [
              { text: p.id, weight: 120, isTitle: true, isId: true },
              { text: p.title, weight: 100, isTitle: true },
              { text: p.description, weight: 50, isTitle: false },
              { text: notes, weight: 35, isTitle: false }
            ]);
            if (!res) return false;
            if (res.snippet) projSnippets.set(p.id, res.snippet);
            return true;
          });
          if (matchedProjs.length) {
            matchingProjHtml = `<div class="proj-section-title">Projects (${matchedProjs.length})</div>` + matchedProjs.map((p) => {
              const isList = p.status === "list";
              const pDesc = projSnippets.get(p.id) || notesPreviewLine(p.metadata?.notes, p.description);
              return `
              <div class="card card-project ${cardPriorityClass(p.priority)}">
                <div class="proj-header-row">
                  <div class="card-body" style="cursor:pointer;" data-action="open-project-tasks" data-id="${escapeHtml(p.id)}">
                    <div class="card-title">${highlightSearchText(p.title, activeSearchTerms)}${idTag(p.id)}${sharedTitleIcon(p.scope)}</div>
                    ${pDesc ? `<div class="card-desc">${highlightSearchText(pDesc, activeSearchTerms)}</div>` : ""}
                    <div class="meta-row">
                      <span class="badge" style="background:var(--accent-soft);color:var(--accent-text);">${isList ? "List" : "Project"}</span>
                      ${priorityBadge(p.priority)}
                      ${otherScopeBadge(p.scope)}
                    </div>
                  </div>
                  <button class="icon-btn" type="button" style="flex-shrink:0;width:34px;height:34px;padding:0;display:inline-flex;align-items:center;justify-content:center;color:var(--muted);" data-action="open-detail" data-stop data-kind="project" data-id="${escapeHtml(p.id)}" aria-label="Edit ${isList ? "list" : "project"}" title="Edit ${isList ? "list" : "project"}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg></button>
                </div>
              </div>
            `;
            }).join("");
          }
        }
        const emptyMsg = app.filterState.includeDone ? proj || app.filterState.tags.length || searchGroups.length ? "No matching completed tasks." : "No completed tasks yet." : app.filterState.blockedOnly && !proj && !app.filterState.tags.length && !searchGroups.length ? "Nothing is currently blocked." : "No matching open tasks.";
        syncInlineQuickAdd(proj);
        const taskHtml = app.filterState.upcoming ? renderUpcomingTaskList({
          next: fNext,
          blocked: fBlocked,
          done: fDone,
          hideProject: Boolean(proj)
        }) : renderGroupedTaskList({
          next: fNext,
          blocked: fBlocked,
          onHold: fOnHold,
          done: fDone,
          hideProject: Boolean(proj),
          emptyText: matchingProjHtml ? "" : emptyMsg
        });
        const hiddenSharedCount = !app.personalOnly ? 0 : proj ? allSource.filter((t) => {
          if (t.project_id !== proj.id || !isSharedScope(t)) return false;
          if (app.filterState.includeDone) return t.status === "done";
          if (app.filterState.blockedOnly)
            return (t.status === "todo" || t.status === "in_progress") && (t.blockers || []).length > 0;
          return t.status === "todo" || t.status === "in_progress";
        }).length : app.filterState.includeDone ? doneList.filter(isSharedScope).length : app.filterState.blockedOnly ? blockedList.filter(isSharedScope).length : app.filterState.upcoming ? [...nextList, ...blockedList].filter(isSharedScope).length : nextList.filter(isSharedScope).length;
        syncScopeFilterBanner(hiddenSharedCount, "task");
        syncPlaceFilterBanner(0);
        content.innerHTML = matchingProjHtml + (matchingProjHtml && !fNext.length && !fBlocked.length && !fOnHold.length && !fDone.length ? "" : taskHtml);
        return;
      }
    }
    syncInlineQuickAdd(null);
    if (app.activeTab === "next") {
      const scopeMatched = nextList.filter(matchScope);
      const awayCount = scopeMatched.filter(isTaskAway).length;
      const nextVisible = scopeMatched.filter((t) => !isTaskHiddenByPlace(t));
      const hiddenCount = scopeMatched.length - nextVisible.length;
      syncScopeFilterBanner(app.personalOnly ? nextList.filter(isSharedScope).length : 0, "task");
      syncPlaceFilterBanner(awayCount);
      const isBrandNew = !app.isOffline && (app.stateCache.allTasks || []).length === 0 && projList.length === 0;
      if (!nextVisible.length && isBrandNew) {
        content.innerHTML = `<div class="empty">No tasks yet \u2014 tap <strong>+ Add</strong> to get started.<div style="margin-top:10px;"><button type="button" class="mini-btn" data-action="open-help-sheet" data-slug="walkthroughs">New here? Open the 5-minute walkthrough \u2192</button></div></div>`;
      } else {
        content.innerHTML = renderGroupedTaskList({
          next: nextVisible,
          emptyText: hiddenCount > 0 ? `${hiddenCount} location-restricted task${hiddenCount === 1 ? "" : "s"} hidden \u2014 tap "Show all" above.` : app.isOffline ? "Offline (no cached tasks here)." : "All clear! No unblocked tasks right now."
        });
      }
    } else {
      const isListTab = app.activeTab === "lists";
      const hiddenSharedCount = app.personalOnly ? projList.filter((p) => isSharedScope(p) && (isListTab ? p.status === "list" : p.status !== "list")).length : 0;
      syncScopeFilterBanner(hiddenSharedCount, isListTab ? "list" : "project");
      syncPlaceFilterBanner(0);
      const rawItems = projList.filter(matchScope);
      const allTasks = app.stateCache.allTasks || [];
      const hasStandaloneOnHold = !isListTab && allTasks.some((t) => !t.project_id && t.status === "on_hold" && matchScope(t));
      if (!rawItems.length && !hasStandaloneOnHold) {
        content.innerHTML = app.activeTab === "lists" ? `<div class="empty">No lists yet \u2014 tap "+ Add" to create one for movies, books, restaurants, or gift ideas.</div>` : `<div class="empty">No projects yet. Tap "+ Add" to create one.</div>`;
        return;
      }
      const items = sortProjects(rawItems, allTasks);
      const canFlagEmpty = Boolean(app.stateCache.lastSyncedAt);
      const countsById = /* @__PURE__ */ new Map();
      for (const p of items) {
        const projTasks = allTasks.filter((t) => t.project_id === p.id && (!app.personalOnly || matchScope(t)));
        countsById.set(p.id, getProjectCounts(projTasks));
      }
      const getProjCounts = (p) => countsById.get(p.id) || { nNext: 0, nBlocked: 0, nOnHold: 0, nDone: 0 };
      const renderProjectCard = (p) => {
        const { nNext, nBlocked, nOnHold, nDone } = getProjCounts(p);
        const isList = p.status === "list";
        const isEmptyActive = canFlagEmpty && p.status === "active" && !p._queued && nNext === 0 && nBlocked === 0 && nOnHold === 0;
        const countParts = [];
        if (nNext)
          countParts.push(
            `${nNext} ${isList ? nNext === 1 ? "item" : "items" : p.status === "active" ? "next" : "open"}`
          );
        if (nBlocked) countParts.push(`${nBlocked} blocked`);
        if (nOnHold) countParts.push(`${nOnHold} on hold`);
        if (!countParts.length && nDone) {
          countParts.push(isEmptyActive ? `All done \xB7 ${nDone}` : `${nDone} done`);
        }
        if (!countParts.length) {
          countParts.push(isEmptyActive ? "Empty" : isList ? "0 items" : "0 tasks");
        }
        const countBadgeClass = isEmptyActive ? "badge-warn" : "badge-neutral";
        const cardAttrs = p._queued ? `data-action="open-detail" data-kind="project" data-id="${escapeHtml(p.id)}"` : `data-action="open-project-tasks" data-id="${escapeHtml(p.id)}"`;
        return `
      <div class="card card-project ${cardPriorityClass(p.priority)}">
        <div class="proj-header-row">
          <div class="card-body" ${cardAttrs}>
            <div class="card-title">${escapeHtml(p.title)}${idTag(p.id)}${sharedTitleIcon(p.scope)}<span class="badge ${countBadgeClass} compact-only">${escapeHtml(countParts.join(" \xB7 "))}</span></div>
            ${notesPreviewLine(p.metadata?.notes, p.description) ? `<div class="card-desc">${escapeHtml(notesPreviewLine(p.metadata?.notes, p.description))}</div>` : ""}
            <div class="meta-row">
              ${isList ? `<span class="badge" style="background:var(--accent-soft);color:var(--accent-text);">List</span>` : ""}
              ${p.status === "completed" ? `<span class="badge badge-neutral">Completed</span>` : p.status === "archived" ? `<span class="badge badge-neutral">Archived</span>` : ""}
              ${isList && p.priority === "medium" ? "" : priorityBadge(p.priority)}
              ${placeBadge(p.place)}
              ${otherScopeBadge(p.scope)}
              <span class="badge ${countBadgeClass}">${escapeHtml(countParts.join(" \xB7 "))}</span>
              ${p.metadata && p.metadata.notes ? `<span class="badge badge-notes">Notes</span>` : ""}
              ${p._queued ? `<span class="badge badge-queued">Queued</span>` : ""}
            </div>
          </div>
          <button class="icon-btn" type="button" style="flex-shrink:0;width:34px;height:34px;padding:0;display:inline-flex;align-items:center;justify-content:center;color:var(--muted);" data-action="open-detail" data-stop data-kind="project" data-id="${escapeHtml(p.id)}" aria-label="Edit ${isList ? "list" : "project"}" title="Edit ${isList ? "list" : "project"}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg></button>
        </div>
      </div>
    `;
      };
      const blockedProjs = items.filter((p) => isProjectInferredBlocked(p, getProjCounts(p)));
      const activeProjs = items.filter((p) => p.status === "active" && !isProjectInferredBlocked(p, getProjCounts(p)));
      const listProjs = items.filter((p) => p.status === "list");
      const onHoldProjs = items.filter((p) => p.status === "on_hold");
      const completedProjs = items.filter((p) => p.status === "completed" || p.status === "archived");
      if (app.activeTab === "lists") {
        if (!listProjs.length) {
          content.innerHTML = `<div class="empty">No lists yet \u2014 tap "+ Add" to create one for movies, books, restaurants, or gift ideas.</div>`;
          return;
        }
        content.innerHTML = listProjs.map(renderProjectCard).join("");
        return;
      }
      const emptyActiveProjs = canFlagEmpty ? activeProjs.filter((p) => {
        if (p._queued) return false;
        const { nNext, nBlocked, nOnHold } = getProjCounts(p);
        return nNext === 0 && nBlocked === 0 && nOnHold === 0;
      }) : [];
      const standaloneOnHoldTasks = allTasks.filter(
        (t) => !t.project_id && t.status === "on_hold" && matchScope(t)
      );
      const sections = [];
      if (emptyActiveProjs.length) {
        const idsAttr = escapeHtml(emptyActiveProjs.map((p) => p.id).join(","));
        const bannerText = emptyActiveProjs.length === 1 ? `1 active project has no open tasks.` : `${emptyActiveProjs.length} active projects have no open tasks.`;
        sections.push(
          `<div class="empty-proj-banner"><span>${bannerText}</span><button type="button" class="mini-btn" data-action="open-cleanup-empty-projects" data-ids="${idsAttr}">Clean up</button></div>`
        );
      }
      if (activeProjs.length) {
        sections.push(
          (blockedProjs.length || onHoldProjs.length || standaloneOnHoldTasks.length || completedProjs.length ? `<div class="proj-section-title">Active Projects (${activeProjs.length})</div>` : "") + activeProjs.map(renderProjectCard).join("")
        );
      }
      if (blockedProjs.length) {
        sections.push(
          `<div class="proj-section-title">Blocked (${blockedProjs.length})</div>` + blockedProjs.map(renderProjectCard).join("")
        );
      }
      if (onHoldProjs.length || standaloneOnHoldTasks.length) {
        const onHoldTotal = onHoldProjs.length + standaloneOnHoldTasks.length;
        sections.push(
          `<div class="proj-section-title">On Hold (${onHoldTotal})</div>` + onHoldProjs.map(renderProjectCard).join("") + standaloneOnHoldTasks.map((t) => renderTaskCard(t, "on_hold", { hideProject: true })).join("")
        );
      }
      if (completedProjs.length) {
        const toggleLabel = showCompletedProjects ? `Hide completed (${completedProjs.length})` : `Show completed (${completedProjs.length})`;
        sections.push(
          `<div class="proj-section-title" style="display:flex;align-items:center;justify-content:space-between;gap:8px;"><span>Completed (${completedProjs.length})</span><button type="button" class="mini-btn" data-action="toggle-show-completed-projects">${toggleLabel}</button></div>` + (showCompletedProjects ? completedProjs.map(renderProjectCard).join("") : "")
        );
      }
      content.innerHTML = sections.length ? sections.join("") : `<div class="empty">No projects yet. Tap "+ Add" to create one.</div>`;
    }
  }
  function syncFilterBarUI(projList = app.stateCache.projects || [], blockedCount = 0, doneCount = 0, viewTags = []) {
    const bar = maybeById("filter-bar");
    const chips = maybeById("filter-chips");
    const inp = maybeInputEl("filter-input");
    const actionsRow = bar ? bar.querySelector(".filter-bar-actions") : null;
    const upcomingBtn = maybeById("filter-upcoming-btn");
    const blockedBtn = maybeById("filter-blocked-btn");
    const doneBtn = maybeById("filter-done-btn");
    const personalBtn = maybeById("filter-personal-btn");
    const scopePicker = maybeById("filter-scope-picker");
    const picker = maybeById("filter-tag-picker");
    if (!bar) return;
    const visible = app.filterState.open || hasActiveFilter();
    bar.classList.toggle("active", visible);
    const searchBtn = maybeById("search-btn");
    if (searchBtn) searchBtn.classList.toggle("active", visible);
    if (!visible) return;
    const chipHtml = [];
    if (app.filterState.projectId) {
      const proj = projList.find((p) => p.id === app.filterState.projectId);
      const label = proj ? proj.title : app.filterState.projectId;
      chipHtml.push(
        `<button type="button" class="filter-chip" data-action="remove-project-filter" data-stop aria-label="Remove project filter" title="Tap to remove"><span>${escapeHtml(label)}${proj ? idTag(proj.id) : ""}</span><span class="filter-chip-close" aria-hidden="true">\xD7</span></button>`
      );
    }
    if (app.filterState.scope) {
      const label = app.filterState.scope;
      chipHtml.push(
        `<button type="button" class="filter-chip" data-action="remove-scope-filter" data-stop aria-label="Remove who filter" title="Tap to remove"><span>Who: ${escapeHtml(label)}</span><span class="filter-chip-close" aria-hidden="true">\xD7</span></button>`
      );
    }
    for (const slug of app.filterState.tags) {
      chipHtml.push(
        `<button type="button" class="filter-chip" data-action="remove-tag-filter" data-stop data-tag="${escapeHtml(slug)}" aria-label="Remove #${escapeHtml(slug)}" title="Tap to remove"><span>#${escapeHtml(slug)}</span><span class="filter-chip-close" aria-hidden="true">\xD7</span></button>`
      );
    }
    if (chips) chips.innerHTML = chipHtml.join("");
    if (inp && document.activeElement !== inp && inp.value !== app.filterState.query) {
      inp.value = app.filterState.query;
    }
    if (upcomingBtn) {
      upcomingBtn.style.display = "";
      upcomingBtn.classList.toggle("active", Boolean(app.filterState.upcoming));
    }
    if (blockedBtn) {
      blockedBtn.textContent = blockedCount ? `Blocked (${blockedCount})` : "Blocked";
      blockedBtn.style.display = "";
      blockedBtn.classList.toggle("active", Boolean(app.filterState.blockedOnly));
    }
    if (doneBtn) {
      doneBtn.textContent = doneCount ? `Done (${doneCount})` : "Done";
      doneBtn.style.display = "";
      doneBtn.classList.toggle("active", Boolean(app.filterState.includeDone));
    }
    if (personalBtn) {
      personalBtn.style.display = "";
      personalBtn.classList.toggle("active", Boolean(app.personalOnly));
    }
    if (actionsRow) actionsRow.style.display = "";
    if (scopePicker) {
      const cfgScopes = Array.isArray(app.householdConfig.scopes) ? app.householdConfig.scopes : [];
      const members = getConfiguredMembers();
      const shared = getSharedScopeName();
      const scopeOptions = cfgScopes.length ? cfgScopes : [...members, ...shared ? [shared] : []];
      const uniqueScopes = [];
      const seen = /* @__PURE__ */ new Set();
      for (const s of scopeOptions) {
        const clean = (s || "").trim();
        const key = clean.toLowerCase();
        if (!clean || seen.has(key)) continue;
        seen.add(key);
        uniqueScopes.push(clean);
      }
      if (uniqueScopes.length > 1) {
        const activeScope = (app.filterState.scope || "").toLowerCase();
        scopePicker.innerHTML = `<span style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--muted);margin-right:2px;">Who</span><button type="button" class="tag-sug-btn${!activeScope ? " active" : ""}" data-action="set-scope-filter" data-scope="">All</button>` + uniqueScopes.map((s) => {
          const active = activeScope === s.toLowerCase();
          return `<button type="button" class="tag-sug-btn${active ? " active" : ""}" data-action="set-scope-filter" data-scope="${escapeHtml(s)}">${escapeHtml(s)}</button>`;
        }).join("");
        scopePicker.classList.add("open");
      } else {
        scopePicker.classList.remove("open");
        scopePicker.innerHTML = "";
      }
    }
    if (picker) {
      const tokens = app.filterState.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const hashTok = tokens.find((tok) => tok.startsWith("#"));
      const countByTag = new Map(viewTags.map((x) => [x.tag, x.count]));
      const combined = viewTags.slice();
      for (const selected of app.filterState.tags) {
        if (!countByTag.has(selected)) {
          combined.push({ tag: selected, count: 0 });
        }
      }
      let showTags = [];
      if (hashTok !== void 0) {
        const prefix = normalizeTagSlug(hashTok);
        showTags = combined.filter((x) => !prefix || x.tag.includes(prefix));
      } else {
        showTags = combined.slice(0, 12);
      }
      if (showTags.length) {
        picker.innerHTML = `<span style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--muted);margin-right:2px;">Tags</span>` + showTags.map((x) => {
          const active = app.filterState.tags.includes(x.tag);
          return `<button type="button" class="tag-sug-btn${active ? " active" : ""}" data-action="toggle-tag-filter" data-tag="${escapeHtml(x.tag)}">#${escapeHtml(x.tag)} (${x.count})</button>`;
        }).join("");
        picker.classList.add("open");
      } else {
        picker.classList.remove("open");
        picker.innerHTML = "";
      }
    }
  }
  function toggleFilterBar() {
    if (app.filterState.open && !hasActiveFilter()) {
      app.filterState.open = false;
      syncTabHighlights();
      render();
      replaceNavState();
      return;
    }
    app.filterState.open = true;
    syncTabHighlights();
    render();
    replaceNavState();
    const inp = maybeInputEl("filter-input");
    if (inp)
      setTimeout(() => {
        inp.focus();
        inp.select();
      }, 30);
  }
  var filterRenderRaf = null;
  function onFilterInput(val) {
    app.filterState.query = val;
    app.filterState.open = true;
    syncTabHighlights();
    replaceNavState();
    if (filterRenderRaf === null) {
      filterRenderRaf = requestAnimationFrame(() => {
        filterRenderRaf = null;
        render();
      });
    }
  }
  function handleFilterInputKeydown(e) {
    const target = e.target;
    if (e.key === "Escape") {
      e.preventDefault();
      clearAllFilters();
    } else if (e.key === "Backspace" && (!target || !target.value)) {
      if (app.filterState.tags.length) {
        app.filterState.tags.pop();
        syncTabHighlights();
        render();
        pushNavState();
      } else if (app.filterState.projectId) {
        app.filterState.projectId = null;
        syncTabHighlights();
        render();
        pushNavState();
      } else if (app.filterState.scope) {
        app.filterState.scope = null;
        syncTabHighlights();
        render();
        pushNavState();
      } else if (app.filterState.includeDone) {
        app.filterState.includeDone = false;
        syncTabHighlights();
        render();
        pushNavState();
      } else if (app.filterState.blockedOnly) {
        app.filterState.blockedOnly = false;
        syncTabHighlights();
        render();
        pushNavState();
      } else if (app.filterState.upcoming) {
        app.filterState.upcoming = false;
        app.filterState.showLater = false;
        syncTabHighlights();
        render();
        pushNavState();
      }
    }
  }
  function toggleFilterBlocked() {
    const next = !app.filterState.blockedOnly;
    app.filterState.blockedOnly = next;
    if (next) {
      app.filterState.upcoming = false;
      app.filterState.showLater = false;
      app.filterState.includeDone = false;
      app.filterState.open = true;
    }
    syncTabHighlights();
    render();
    pushNavState();
  }
  function toggleFilterDone() {
    const next = !app.filterState.includeDone;
    app.filterState.includeDone = next;
    if (next) {
      app.filterState.upcoming = false;
      app.filterState.showLater = false;
      app.filterState.blockedOnly = false;
      app.filterState.open = true;
    }
    syncTabHighlights();
    render();
    pushNavState();
  }
  function toggleFilterUpcoming() {
    const next = !app.filterState.upcoming;
    app.filterState.upcoming = next;
    if (!next) {
      app.filterState.showLater = false;
    } else {
      app.filterState.blockedOnly = false;
      app.filterState.includeDone = false;
      app.filterState.open = true;
    }
    syncTabHighlights();
    render();
    pushNavState();
  }
  function removeUpcomingFilter() {
    app.filterState.upcoming = false;
    app.filterState.showLater = false;
    if (!hasActiveFilter()) app.filterState.open = false;
    syncTabHighlights();
    render();
    pushNavState();
  }
  function toggleFilterShowLater() {
    app.filterState.showLater = !app.filterState.showLater;
    render();
    replaceNavState();
  }
  function removeProjectFilter() {
    app.filterState.projectId = null;
    if (!hasActiveFilter()) app.filterState.open = false;
    syncTabHighlights();
    render();
    pushNavState();
  }
  function setScopeFilter(scope) {
    const clean = (scope || "").trim();
    const next = clean && (app.filterState.scope || "").toLowerCase() !== clean.toLowerCase() ? clean : null;
    app.filterState.scope = next;
    app.filterState.open = true;
    syncTabHighlights();
    render();
    pushNavState();
  }
  function removeScopeFilter() {
    app.filterState.scope = null;
    if (!hasActiveFilter()) app.filterState.open = false;
    syncTabHighlights();
    render();
    pushNavState();
  }
  function removeTagFilter(slug) {
    app.filterState.tags = app.filterState.tags.filter((t) => t !== slug);
    if (!hasActiveFilter()) app.filterState.open = false;
    syncTabHighlights();
    render();
    pushNavState();
  }
  function clearAllFilters() {
    app.filterState = defaultFilterState();
    const inp = maybeInputEl("filter-input");
    if (inp) inp.value = "";
    syncTabHighlights();
    render();
    pushNavState();
  }
  function parseSearchQuery(rawQuery) {
    const input = (rawQuery || "").trim();
    if (!input) return [];
    const groups = [[]];
    let i = 0;
    while (i < input.length) {
      while (i < input.length && /\s/.test(input[i])) i++;
      if (i >= input.length) break;
      if (input[i] === "|") {
        if (groups[groups.length - 1].length > 0) groups.push([]);
        i++;
        continue;
      }
      if (input[i] === '"') {
        i++;
        const start2 = i;
        while (i < input.length && input[i] !== '"') i++;
        const phrase = input.slice(start2, i).trim().toLowerCase();
        if (i < input.length && input[i] === '"') i++;
        if (phrase && phrase !== "#") {
          groups[groups.length - 1].push(phrase);
        }
        continue;
      }
      const start = i;
      while (i < input.length && !/\s/.test(input[i]) && input[i] !== "|" && input[i] !== '"') i++;
      const rawTok = input.slice(start, i);
      if (rawTok === "OR") {
        if (groups[groups.length - 1].length > 0) groups.push([]);
        continue;
      }
      const tok = rawTok.toLowerCase();
      if (tok && tok !== "#") {
        groups[groups.length - 1].push(tok);
      }
    }
    return groups.filter((g) => g.length > 0);
  }
  function flattenSearchTerms(groups) {
    const seen = /* @__PURE__ */ new Set();
    for (const g of groups) {
      for (const term of g) {
        if (term) seen.add(term);
      }
    }
    return Array.from(seen).sort((a, b) => b.length - a.length);
  }
  function highlightSearchText(text, terms) {
    const raw = text || "";
    if (!raw || !terms.length) return escapeHtml(raw);
    const lower = raw.toLowerCase();
    const ranges = [];
    for (const term of terms) {
      if (!term) continue;
      let from = 0;
      while (from <= lower.length - term.length) {
        const idx = lower.indexOf(term, from);
        if (idx === -1) break;
        ranges.push([idx, idx + term.length]);
        from = idx + term.length;
      }
    }
    if (!ranges.length) return escapeHtml(raw);
    ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    const merged = [];
    for (const [s, e] of ranges) {
      if (!merged.length || s > merged[merged.length - 1][1]) {
        merged.push([s, e]);
      } else if (e > merged[merged.length - 1][1]) {
        merged[merged.length - 1][1] = e;
      }
    }
    let out = "";
    let cursor = 0;
    for (const [s, e] of merged) {
      if (s > cursor) out += escapeHtml(raw.slice(cursor, s));
      out += `<mark class="search-hit">${escapeHtml(raw.slice(s, e))}</mark>`;
      cursor = e;
    }
    if (cursor < raw.length) out += escapeHtml(raw.slice(cursor));
    return out;
  }
  function scoreAndClause(terms, fields) {
    let total = 0;
    let matchedSnippet = "";
    for (const tok of terms) {
      let best = 0;
      for (const f of fields) {
        const lower = (f.text || "").toLowerCase();
        if (!lower) continue;
        if (f.isId) {
          if ((tok.startsWith("t-") || tok.startsWith("p-")) && lower.startsWith(tok)) {
            const pts = f.weight + (lower === tok ? 25 : 0);
            if (pts > best) best = pts;
          }
          continue;
        }
        const idx = lower.indexOf(tok);
        if (idx !== -1) {
          const pts = f.weight + (idx === 0 ? 15 : 0);
          if (pts > best) {
            best = pts;
            if (!f.isTitle && !matchedSnippet) {
              const start = Math.max(0, idx - 24);
              const end = Math.min(f.text.length, idx + tok.length + 56);
              matchedSnippet = (start > 0 ? "\u2026" : "") + f.text.slice(start, end).replace(/\s+/g, " ").trim() + (end < f.text.length ? "\u2026" : "");
            }
          }
        }
      }
      if (best === 0) return null;
      total += best;
    }
    return { score: total, snippet: matchedSnippet };
  }
  function scoreItemSearch(tokensOrGroups, fields) {
    if (!tokensOrGroups.length) return { score: 0, snippet: "" };
    const groups = Array.isArray(tokensOrGroups[0]) ? tokensOrGroups : [tokensOrGroups];
    let bestScore = null;
    for (const clause of groups) {
      if (!clause.length) continue;
      const res = scoreAndClause(clause, fields);
      if (res && (!bestScore || res.score > bestScore.score)) {
        bestScore = res;
      }
    }
    return bestScore;
  }
  function syncTabHighlights() {
    const filtering = hasActiveFilter() && !(!app.filterState.projectId && !app.filterState.tags.length && !app.filterState.upcoming && !app.filterState.blockedOnly && !app.filterState.includeDone && app.filterState.query.trim() === "#");
    ["next", "projects", "lists"].forEach((t) => {
      const el = maybeById(`tab-${t}`);
      if (el) el.classList.toggle("active", !filtering && t === app.activeTab);
    });
  }
  function openProjectTasks(projectId) {
    app.filterState.open = true;
    app.filterState.projectId = projectId;
    app.filterState.query = "";
    const inp = maybeInputEl("filter-input");
    if (inp) inp.value = "";
    syncTabHighlights();
    render();
    pushNavState();
    const sa = maybeById("scroll-area");
    if (sa) sa.scrollTop = 0;
  }
  var showCompletedProjects = false;
  function toggleShowCompletedProjects() {
    showCompletedProjects = !showCompletedProjects;
    render();
  }
  function toggleFilterIncludeDone(checked) {
    app.filterState.includeDone = Boolean(checked);
    render();
    replaceNavState();
  }

  // src/household/static/ui/ts/format.ts
  function escapeHtml(str) {
    return String(str || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  var MONTH_MAP = {
    jan: 1,
    january: 1,
    feb: 2,
    february: 2,
    mar: 3,
    march: 3,
    apr: 4,
    april: 4,
    may: 5,
    jun: 6,
    june: 6,
    jul: 7,
    july: 7,
    aug: 8,
    august: 8,
    sep: 9,
    sept: 9,
    september: 9,
    oct: 10,
    october: 10,
    nov: 11,
    november: 11,
    dec: 12,
    december: 12
  };
  function isValidCalendarDate(year, month, day) {
    if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
    const dt = new Date(Date.UTC(year, month - 1, day));
    return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
  }
  function inferYearForMonthDay(month, day) {
    const now = /* @__PURE__ */ new Date();
    const y = now.getFullYear();
    const candidate = new Date(y, month - 1, day);
    const diffDays = (candidate.getTime() - now.getTime()) / 864e5;
    return diffDays < -60 ? y + 1 : y;
  }
  function gcalDayLink(year, month, day, label) {
    const pad = (n) => String(n).padStart(2, "0");
    const url = `https://calendar.google.com/calendar/r/day/${year}/${month}/${day}`;
    return `<a href="${url}" target="_blank" rel="noopener noreferrer" title="Open ${year}-${pad(month)}-${pad(day)} in Google Calendar">${label}</a>`;
  }
  function renderInlineMarkdown(escapedLine) {
    let s = escapedLine;
    const placeholders = [];
    const stash = (html) => {
      placeholders.push(html);
      return `\0P${placeholders.length - 1}\0`;
    };
    s = s.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${code}</code>`));
    s = s.replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+|tel:[^\s)]+)\)/g,
      (_, label, url) => stash(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`)
    );
    s = s.replace(
      /&lt;(https?:\/\/[^\s]+?)&gt;/g,
      (_, url) => stash(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)
    );
    const docSlugMap = {
      "walkthroughs.md": "walkthroughs",
      "user_guide.md": "user-guide",
      "power_user.md": "power-user",
      "agent.md": "agent"
    };
    s = s.replace(
      /\[([^\]]+)\]\(([^)\s#]+\.md)(#[^)\s]*)?\)/gi,
      (_, label, file, anchor) => {
        const base = file.split("/").pop()?.toLowerCase() || "";
        const slug = docSlugMap[base];
        if (slug) {
          return stash(
            `<a href="#guide-${escapeHtml(slug)}" data-action="set-help-tab" data-prevent data-slug="${escapeHtml(slug)}">${label}</a>`
          );
        }
        const cleanPath = file.replace(/^\.\//, "").replace(/^\.\.\//, "");
        const repoPath = file.startsWith("../") ? cleanPath : `docs/${cleanPath}`;
        const ghUrl = `https://github.com/steven807/household/blob/main/${repoPath}${anchor || ""}`;
        return stash(`<a href="${ghUrl}" target="_blank" rel="noopener noreferrer">${label}</a>`);
      }
    );
    s = s.replace(/\bhttps?:\/\/[^\s<]+/g, (raw) => {
      const cleaned = raw.replace(/[.,;:!?)]+$/, "");
      const trail = raw.slice(cleaned.length);
      return stash(`<a href="${cleaned}" target="_blank" rel="noopener noreferrer">${cleaned}</a>`) + trail;
    });
    s = s.replace(
      /\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g,
      (email) => stash(`<a href="mailto:${email}">${email}</a>`)
    );
    s = s.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m, ys, ms, ds) => {
      const y = Number(ys);
      const mo = Number(ms);
      const d = Number(ds);
      return isValidCalendarDate(y, mo, d) ? stash(gcalDayLink(y, mo, d, m)) : m;
    });
    s = s.replace(
      /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/gi,
      (m, monStr, dayStr, yearStr) => {
        const mo = MONTH_MAP[monStr.toLowerCase()];
        const d = Number(dayStr);
        const y = yearStr ? Number(yearStr) : inferYearForMonthDay(mo, d);
        return isValidCalendarDate(y, mo, d) ? stash(gcalDayLink(y, mo, d, m)) : m;
      }
    );
    s = s.replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/g, (m, ms, ds, ys) => {
      const mo = Number(ms);
      const d = Number(ds);
      const y = ys.length === 2 ? 2e3 + Number(ys) : Number(ys);
      return isValidCalendarDate(y, mo, d) ? stash(gcalDayLink(y, mo, d, m)) : m;
    });
    s = s.replace(
      /(?<!\d)(\+?1[-.\s]?)?(?:\(\d{3}\)\s*|\d{3}[-.\s])\d{3}[-.\s]\d{4}\b|\b\d{3}-\d{4}\b/g,
      (phone) => {
        const digits = phone.replace(/[^\d+]/g, "");
        return stash(`<a href="tel:${digits}">${phone}</a>`);
      }
    );
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>");
    s = s.replace(/\u0000P(\d+)\u0000/g, (_, idx) => placeholders[Number(idx)]);
    return s;
  }
  function renderMarkdown(raw) {
    const text = String(raw || "").replace(/\r\n/g, "\n");
    if (!text.trim()) return "";
    const escaped = escapeHtml(text);
    const blocks = [];
    const withPlaceholders = escaped.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code) => {
      blocks.push(`<pre><code>${code.replace(/\n$/, "")}</code></pre>`);
      return `
\0B${blocks.length - 1}\0
`;
    });
    const lines = withPlaceholders.split("\n");
    const out = [];
    let listTag = null;
    let paraLines = [];
    const flushPara = () => {
      if (!paraLines.length) return;
      out.push(`<p>${paraLines.map(renderInlineMarkdown).join("<br/>")}</p>`);
      paraLines = [];
    };
    const closeList = () => {
      if (!listTag) return;
      out.push(`</${listTag}>`);
      listTag = null;
    };
    for (const line of lines) {
      const trimmed = line.trim();
      const blockMatch = trimmed.match(/^\u0000B(\d+)\u0000$/);
      if (blockMatch) {
        flushPara();
        closeList();
        out.push(blocks[Number(blockMatch[1])]);
        continue;
      }
      if (!trimmed) {
        flushPara();
        closeList();
        continue;
      }
      if (/^-{3,}$/.test(trimmed)) {
        flushPara();
        closeList();
        continue;
      }
      const bqMatch = trimmed.match(/^>\s+(.+)$/);
      if (bqMatch) {
        flushPara();
        closeList();
        out.push(`<blockquote class="md-quote">${renderInlineMarkdown(bqMatch[1])}</blockquote>`);
        continue;
      }
      const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
      if (hMatch) {
        flushPara();
        closeList();
        const lvl = hMatch[1].length;
        out.push(`<h${lvl}>${renderInlineMarkdown(hMatch[2])}</h${lvl}>`);
        continue;
      }
      const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
      if (ulMatch) {
        flushPara();
        if (listTag !== "ul") {
          closeList();
          listTag = "ul";
          out.push("<ul>");
        }
        out.push(`<li>${renderInlineMarkdown(ulMatch[1])}</li>`);
        continue;
      }
      const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
      if (olMatch) {
        flushPara();
        if (listTag !== "ol") {
          closeList();
          listTag = "ol";
          out.push("<ol>");
        }
        out.push(`<li>${renderInlineMarkdown(olMatch[1])}</li>`);
        continue;
      }
      closeList();
      paraLines.push(trimmed);
    }
    flushPara();
    closeList();
    return out.join("");
  }
  function renderGuideDocument(markdown, openFirst = true) {
    const cleaned = String(markdown || "").replace(/\r\n?/g, "\n").replace(/^#\s+[^\n]+\n+/, "");
    const parts = cleaned.split(/^##\s+/m);
    const introRaw = (parts[0] || "").trim();
    const sections = parts.slice(1);
    const chunks = [];
    if (introRaw) {
      chunks.push(`<div class="guide-intro md-content">${renderMarkdown(introRaw)}</div>`);
    }
    sections.forEach((sec, idx) => {
      const nlIdx = sec.indexOf("\n");
      const heading = (nlIdx >= 0 ? sec.slice(0, nlIdx) : sec).trim();
      const body = (nlIdx >= 0 ? sec.slice(nlIdx + 1) : "").trim();
      const openAttr = openFirst && idx === 0 ? " open" : "";
      chunks.push(
        `<details class="guide-section"${openAttr}><summary><span class="guide-summary-text">${renderInlineMarkdown(heading)}</span></summary><div class="guide-body md-content">${renderMarkdown(body)}</div></details>`
      );
    });
    return chunks.join("");
  }
  function notesPreviewLine(notes, fallbackDesc) {
    const raw = (notes || fallbackDesc || "").trim();
    if (!raw) return "";
    const firstLine = raw.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) || "";
    return firstLine.replace(/^#{1,6}\s+/, "").replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, "").replace(/^\d+\.\s+/, "").replace(/^>\s+/, "").replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1").replace(/[*_`~]+/g, "").trim();
  }
  function scopeBadge(scope) {
    const sharedLow = getSharedScopeName().toLowerCase();
    const s = (scope || sharedLow || "").toLowerCase();
    if (sharedLow && s === sharedLow) {
      return `<span class="badge badge-shared">${escapeHtml(scope)}</span>`;
    }
    const members = getConfiguredMembers();
    const idx = members.findIndex((m) => m.toLowerCase() === s);
    const cls = idx >= 0 ? `badge-member-${idx % 4}` : "badge-shared";
    return `<span class="badge ${cls}">${escapeHtml(scope)}</span>`;
  }
  function sharedTitleIcon(scope) {
    const sharedLow = getSharedScopeName().toLowerCase();
    if (!sharedLow || (scope || "").toLowerCase() !== sharedLow) return "";
    return `<span class="shared-icon" title="${escapeHtml(getSharedScopeName())}" aria-label="${escapeHtml(getSharedScopeName())}"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></span>`;
  }
  function otherScopeBadge(scope) {
    const s = (scope || "").toLowerCase();
    const sharedLow = getSharedScopeName().toLowerCase();
    if (!s || sharedLow && s === sharedLow || s === app.activeUser.toLowerCase()) return "";
    return scopeBadge(scope);
  }
  function cardPriorityClass(priority) {
    const p = (priority || "medium").toLowerCase();
    if (p === "high") return "card-high";
    if (p === "low") return "card-low";
    return "";
  }
  function priorityBadge(priority, dueEscalated = false) {
    const p = (priority || "medium").toLowerCase();
    if (p === "high") {
      return `<span class="badge badge-high">${dueEscalated ? "High \xB7 Due soon" : "High"}</span>`;
    }
    if (p === "low") {
      return `<span class="badge badge-low">Low</span>`;
    }
    return "";
  }
  function repeatBadge(rec) {
    if (!rec || !rec.frequency) return "";
    const iv = rec.interval || 1;
    const single = {
      daily: "Daily",
      weekly: "Weekly",
      monthly: "Monthly",
      yearly: "Yearly"
    };
    const shortUnit = { daily: "d", weekly: "wk", monthly: "mo", yearly: "yr" };
    let label = iv === 1 ? single[rec.frequency] || rec.frequency : `Every ${iv} ${shortUnit[rec.frequency] || rec.frequency}`;
    if (rec.mode === "after_completion") label += " \xB7 after done";
    if (rec.ends_on) {
      const endIso = rec.ends_on.slice(0, 10);
      const parts = endIso.split("-").map(Number);
      if (parts.length === 3 && !parts.some(isNaN)) {
        const d = new Date(parts[0], parts[1] - 1, parts[2]);
        const sameYear = d.getFullYear() === (/* @__PURE__ */ new Date()).getFullYear();
        const fmt = d.toLocaleDateString([], sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
        label += ` \xB7 until ${fmt}`;
      } else {
        label += ` \xB7 until ${endIso}`;
      }
    }
    return `<span class="badge badge-repeat">\u21BB ${escapeHtml(label)}</span>`;
  }
  function reminderBadge(remindAt, remindedAt) {
    if (!remindAt || remindedAt) return "";
    const dt = new Date(remindAt);
    if (isNaN(dt.getTime())) return "";
    const label = dt.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    return `<span class="badge badge-remind">\u{1F514} ${escapeHtml(label)}</span>`;
  }
  function idTag(id) {
    if (!id || String(id).startsWith("q-")) return "";
    return `<span class="entity-id">${escapeHtml(id)}</span>`;
  }
  function constraintWarningBadge(warnings) {
    if (!warnings || !warnings.length) return "";
    const hasHold = warnings.some((w) => String(w).startsWith("On hold"));
    const hasDue = warnings.some(
      (w) => !String(w).startsWith("Priority is ") && !String(w).startsWith("On hold")
    );
    const hasPrio = warnings.some((w) => String(w).startsWith("Priority is "));
    const parts = [];
    if (hasHold) parts.push("On hold");
    if (hasDue) parts.push("Due date");
    if (hasPrio) parts.push("Priority");
    const label = `\u26A0 ${parts.join(" & ")}`;
    return `<span class="badge badge-warn">${label}</span>`;
  }
  function blockerTypeIcon(depType) {
    const t = String(depType || "").toLowerCase();
    const map = {
      defer: { icon: "\u23F3", label: "Deferred" },
      date: { icon: "\u{1F4C5}", label: "Date blocker" },
      task: { icon: "\u{1F517}", label: "Blocked by task" },
      email: { icon: "\u2709\uFE0F", label: "Waiting on email" },
      person: { icon: "\u{1F464}", label: "Waiting on person" }
    };
    const entry = map[t] || { icon: "\u{1F6A7}", label: depType ? `Blocked (${depType})` : "Blocked" };
    return `<span title="${escapeHtml(entry.label)}" aria-label="${escapeHtml(entry.label)}" style="margin-right:3px;">${entry.icon}</span>`;
  }
  function blockerStateNoteHtml(b) {
    if (!b || b.dep_type !== "task") return "";
    const notes = [];
    if (b.target_status === "cancelled") {
      notes.push(`<span class="badge badge-warn" style="margin-left:5px;">cancelled</span>`);
    } else if (b.target_status === "missing") {
      notes.push(`<span class="badge badge-warn" style="margin-left:5px;">deleted</span>`);
    } else if (b.target_status === "on_hold") {
      notes.push(`<span class="badge badge-warn" style="margin-left:5px;">on hold</span>`);
    }
    if (b.target_project_status === "on_hold") {
      notes.push(`<span class="badge badge-neutral" style="margin-left:5px;">project on hold</span>`);
    }
    return notes.join("");
  }
  function blockerLabelHtml(b, stopPropagation = false) {
    const descHtml = escapeHtml(b.description);
    if (b.dep_type === "task" && b.target_task_id && b.target_status !== "missing") {
      const stopAttr = stopPropagation ? " data-stop" : "";
      return `<span class="blocker-link" role="button" tabindex="0" data-action="open-detail" data-keydown-action="open-detail"${stopAttr} data-kind="task" data-id="${escapeHtml(b.target_task_id)}">${descHtml}</span>`;
    }
    return descHtml;
  }
  function blockerDeadEndWaiveBtn(b) {
    if (!b || !b.id || b.dep_type !== "task") return "";
    if (b.target_status !== "cancelled" && b.target_status !== "missing" && b.target_status !== "on_hold" && b.target_project_status !== "on_hold")
      return "";
    return `<button type="button" class="mini-btn" style="padding:2px 8px;font-size:11px;flex-shrink:0;" data-action="quick-waive-blocker" data-stop data-id="${escapeHtml(b.id)}">Waive</button>`;
  }
  async function quickWaiveBlocker(depId) {
    await clearBlocker(depId);
    refresh();
  }
  function normalizeTagSlug(raw) {
    return String(raw || "").trim().replace(/^#+/, "").toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9_-]/g, "").replace(/^[-_]+|[-_]+$/g, "");
  }
  function getTaskTags(t) {
    if (!t) return [];
    const metaTags = t.metadata && Array.isArray(t.metadata.tags) ? t.metadata.tags : [];
    const raw = Array.isArray(t.tags) ? t.tags : metaTags;
    return raw.map(normalizeTagSlug).filter(Boolean);
  }
  function tagBadgesHtml(t) {
    const tags = getTaskTags(t);
    if (!tags.length) return "";
    return tags.map(
      (slug) => `<button type="button" class="badge badge-tag" data-action="open-tag-view" data-stop data-tag="${escapeHtml(slug)}">#${escapeHtml(slug)}</button>`
    ).join("");
  }
  function collectTagsFromTasks(tasks) {
    const counts = /* @__PURE__ */ new Map();
    for (const t of tasks || []) {
      for (const slug of getTaskTags(t)) {
        counts.set(slug, (counts.get(slug) || 0) + 1);
      }
    }
    return Array.from(counts.entries()).map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }
  function toggleTagFilter(slug) {
    const clean = normalizeTagSlug(slug);
    if (!clean) return;
    if (app.filterState.tags.includes(clean)) {
      app.filterState.tags = app.filterState.tags.filter((t) => t !== clean);
      syncTabHighlights();
      render();
      pushNavState();
    } else {
      openTagView(clean);
    }
  }
  function collectKnownTags() {
    const me = app.activeUser.toLowerCase();
    const counts = /* @__PURE__ */ new Map();
    for (const t of app.stateCache.allTasks || []) {
      const s = (t.scope || "").toLowerCase();
      if (s !== me && s !== "shared") continue;
      for (const slug of getTaskTags(t)) {
        counts.set(slug, (counts.get(slug) || 0) + 1);
      }
    }
    return Array.from(counts.entries()).map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }
  function openTagView(slug) {
    const clean = normalizeTagSlug(slug);
    if (!clean) return;
    app.filterState.open = true;
    if (!app.filterState.tags.includes(clean)) {
      app.filterState.tags.push(clean);
    }
    const cleanedQuery = app.filterState.query.split(/\s+/).filter((tok) => tok && !tok.startsWith("#")).join(" ");
    app.filterState.query = cleanedQuery;
    const inp = maybeInputEl("filter-input");
    if (inp) inp.value = cleanedQuery;
    syncTabHighlights();
    render();
    pushNavState();
    const sa = maybeById("scroll-area");
    if (sa) sa.scrollTop = 0;
  }
  function checklistBadge(meta, extraClass = "") {
    const list = meta && Array.isArray(meta.checklist) ? meta.checklist : [];
    if (!list.length) return "";
    const done = list.filter((i) => i && i.done).length;
    const cls = done === list.length ? "badge-check" : "badge-neutral";
    return `<span class="badge ${cls} ${extraClass}">\u2611 ${done}/${list.length}</span>`;
  }
  function unblocksBadge(count, taskId = "") {
    if (!count) return "";
    if (taskId) {
      return `<button type="button" class="badge badge-neutral title-badge unblocks-btn" title="Needed by ${count} task(s) \u2014 tap to view" data-action="open-downstream" data-stop data-id="${escapeHtml(taskId)}">\u{1F513} ${count}</button>`;
    }
    return `<span class="badge badge-neutral title-badge" title="Needed by ${count} task(s)">\u{1F513} ${count}</span>`;
  }
  function openDownstreamFromCard(taskId) {
    openDetailModal("task", taskId, { expandDownstream: true });
  }
  function isoToLocalInputValue(iso) {
    if (!iso) return "";
    const dt = new Date(iso);
    if (isNaN(dt.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
  }
  function localInputValueToIso(val) {
    if (!val) return null;
    const dt = new Date(val);
    return isNaN(dt.getTime()) ? null : dt.toISOString();
  }
  function toggleRepeatBox(prefix) {
    const freq = selectEl(`${prefix}-repeat-freq`).value;
    const box = byId(`${prefix}-repeat-box`);
    const unitEl = byId(`${prefix}-repeat-unit`);
    const units = {
      daily: "day(s)",
      weekly: "week(s)",
      monthly: "month(s)",
      yearly: "year(s)"
    };
    box.style.display = freq === "none" ? "none" : "block";
    if (units[freq]) unitEl.textContent = units[freq];
  }
  function readRepeatFromForm(prefix) {
    const freq = selectEl(`${prefix}-repeat-freq`).value;
    if (!freq || freq === "none") return null;
    const rec = {
      frequency: freq,
      interval: Math.max(1, parseInt(inputEl(`${prefix}-repeat-interval`).value || "1", 10)),
      mode: selectEl(`${prefix}-repeat-mode`).value || "schedule",
      lead_days: Math.max(0, parseInt(inputEl(`${prefix}-repeat-lead`).value || "0", 10))
    };
    const endEl = document.getElementById(`${prefix}-repeat-end`);
    const endVal = (endEl?.value || "").trim();
    if (endVal) rec.ends_on = endVal;
    return rec;
  }
  function writeRepeatToForm(prefix, rec) {
    const endEl = document.getElementById(`${prefix}-repeat-end`);
    if (!rec || !rec.frequency) {
      selectEl(`${prefix}-repeat-freq`).value = "none";
      inputEl(`${prefix}-repeat-interval`).value = "1";
      selectEl(`${prefix}-repeat-mode`).value = "schedule";
      inputEl(`${prefix}-repeat-lead`).value = "0";
      if (endEl) endEl.value = "";
    } else {
      selectEl(`${prefix}-repeat-freq`).value = rec.frequency;
      inputEl(`${prefix}-repeat-interval`).value = String(rec.interval || 1);
      selectEl(`${prefix}-repeat-mode`).value = rec.mode || "schedule";
      inputEl(`${prefix}-repeat-lead`).value = String(rec.lead_days || 0);
      if (endEl) endEl.value = (rec.ends_on || "").slice(0, 10);
    }
    toggleRepeatBox(prefix);
  }

  // src/household/static/ui/ts/detail-tabs.ts
  var detailState = {
    target: null,
    activeTab: "notes",
    checklist: [],
    editingChecklistIdx: null,
    checklistOrdered: false,
    tags: [],
    blockersCount: 0,
    selectedBlockerTaskId: null,
    selectedBlockerTaskTitle: "",
    blockers: [],
    pendingBlockers: [],
    pendingConfirmAction: null
  };
  function renderDetailTags() {
    const box = maybeById("d-tag-chips");
    if (!box) return;
    box.innerHTML = detailState.tags.map(
      (slug) => `
    <span class="tag-chip">#${escapeHtml(slug)}<button type="button" data-action="remove-detail-tag" data-stop data-tag="${escapeHtml(slug)}" aria-label="Remove tag ${escapeHtml(slug)}">\xD7</button></span>
  `
    ).join("");
  }
  function addDetailTag(raw) {
    const parts = String(raw || "").split(/[,\s]+/).map(normalizeTagSlug).filter(Boolean);
    let changed = false;
    for (const slug of parts) {
      if (!detailState.tags.includes(slug)) {
        detailState.tags.push(slug);
        changed = true;
      }
    }
    if (changed) renderDetailTags();
    renderTagSuggestions(true);
  }
  function removeDetailTag(slug) {
    detailState.tags = detailState.tags.filter((t) => t !== slug);
    renderDetailTags();
    renderTagSuggestions(false);
  }
  function commitPendingTagInput() {
    const inp = maybeInputEl("d-tag-input");
    if (!inp) return;
    const raw = inp.value.trim();
    if (raw) {
      addDetailTag(raw);
      inp.value = "";
    }
  }
  function handleTagInputKeydown(e) {
    const inp = e.target;
    if (!inp) return;
    if (e.key === "Enter" || e.key === "," || e.key === " ") {
      if (inp.value.trim()) {
        e.preventDefault();
        commitPendingTagInput();
      } else if (e.key === "Enter") {
        e.preventDefault();
      }
    } else if (e.key === "Backspace" && !inp.value && detailState.tags.length) {
      detailState.tags.pop();
      renderDetailTags();
      renderTagSuggestions(true);
    }
  }
  function renderTagSuggestions(show = false) {
    const box = maybeById("d-tag-suggestions");
    const inp = maybeInputEl("d-tag-input");
    if (!box || !inp) return;
    const q = normalizeTagSlug(inp.value);
    const candidates = collectKnownTags().filter((x) => !detailState.tags.includes(x.tag) && (!q || x.tag.includes(q))).slice(0, 8);
    if (!candidates.length || !show && !box.classList.contains("open")) {
      box.classList.remove("open");
      box.innerHTML = "";
      return;
    }
    box.innerHTML = candidates.map(
      (x) => `
    <button type="button" class="tag-sug-btn" data-mousedown-action="add-detail-tag" data-tag="${escapeHtml(x.tag)}">#${escapeHtml(x.tag)}</button>
  `
    ).join("");
    box.classList.add("open");
  }
  function hideTagSuggestions() {
    const box = maybeById("d-tag-suggestions");
    if (box) box.classList.remove("open");
  }
  function setDetailTab(tabName) {
    detailState.activeTab = tabName;
    document.querySelectorAll("#d-tabs .detail-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.dtab === tabName);
    });
    ["notes", "checklist", "blockers", "schedule"].forEach((name) => {
      const pane = maybeById(`d-pane-${name}`);
      if (pane) pane.classList.toggle("active", name === tabName);
    });
    const body = maybeById("detail-body");
    if (body) body.scrollTop = 0;
  }
  function updateDetailTabBadges() {
    const notesBtn = document.querySelector('#d-tabs .detail-tab[data-dtab="notes"]');
    const checkBtn = document.querySelector('#d-tabs .detail-tab[data-dtab="checklist"]');
    const blockBtn = document.querySelector('#d-tabs .detail-tab[data-dtab="blockers"]');
    const schedBtn = document.querySelector('#d-tabs .detail-tab[data-dtab="schedule"]');
    if (notesBtn) {
      const hasNotes = Boolean((textareaEl("d-notes").value || "").trim());
      notesBtn.innerHTML = hasNotes ? `Notes<span class="tab-dot"></span>` : "Notes";
    }
    if (checkBtn) {
      if (detailState.checklist.length) {
        const doneCount = detailState.checklist.filter((i) => i.done).length;
        checkBtn.textContent = `List ${doneCount}/${detailState.checklist.length}`;
      } else {
        checkBtn.textContent = "Checklist";
      }
    }
    if (blockBtn) {
      blockBtn.textContent = detailState.blockersCount > 0 ? `Blockers (${detailState.blockersCount})` : "Blockers";
    }
    if (schedBtn) {
      const freqVal = maybeById("d-repeat-freq")?.value || "";
      const hasSched = Boolean(
        maybeInputEl("d-due")?.value || maybeInputEl("d-remind")?.value || freqVal && freqVal !== "none"
      );
      schedBtn.innerHTML = hasSched ? `Schedule<span class="tab-dot"></span>` : "Schedule";
    }
  }
  function makeChecklistId() {
    return `${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 6)}`;
  }
  var checklistPendingByTask = /* @__PURE__ */ new Map();
  var checklistChain = Promise.resolve();
  function hasPendingChecklistOps(taskId) {
    if ((checklistPendingByTask.get(taskId) || 0) > 0) return true;
    return app.outbox.some((o) => o.kind === "checklist_ops" && o.taskId === taskId);
  }
  function advanceUpdatedAt(current, next) {
    if (!next) return current || null;
    if (!current) return next;
    return next > current ? next : current;
  }
  function syncLocalTaskUpdatedAt(taskId, updatedAt) {
    if (!updatedAt) return;
    let changed = false;
    for (const arr of [
      app.stateCache.allTasks,
      app.stateCache.nextActions,
      app.stateCache.blockedTasks,
      app.stateCache.completedTasks
    ]) {
      if (!Array.isArray(arr)) continue;
      const found = arr.find((t) => t.id === taskId);
      if (found) {
        const next = advanceUpdatedAt(found.updated_at, updatedAt);
        if (next && next !== found.updated_at) {
          found.updated_at = next;
          changed = true;
        }
      }
    }
    if (changed) saveCache();
  }
  async function flushPendingChecklistOps() {
    try {
      await checklistChain;
    } catch {
    }
  }
  function syncLocalChecklistCache(taskId, list, ordered = detailState.checklistOrdered, updatedAt) {
    for (const arr of [
      app.stateCache.allTasks,
      app.stateCache.nextActions,
      app.stateCache.blockedTasks,
      app.stateCache.completedTasks
    ]) {
      if (!Array.isArray(arr)) continue;
      const found = arr.find((t) => t.id === taskId);
      if (found) {
        found.metadata = { ...found.metadata || {}, checklist: list, checklist_ordered: Boolean(ordered) };
        if (updatedAt) {
          const next = advanceUpdatedAt(found.updated_at, updatedAt);
          if (next) found.updated_at = next;
        }
      }
    }
    saveCache();
    render();
  }
  async function persistChecklistOps(ops) {
    if (!ops || !ops.length) return;
    const target = detailState.target;
    if (!target || target.mode !== "edit" || target.kind !== "task" || !target.id) {
      return;
    }
    const taskId = target.id;
    const cleanList = detailState.checklist.map((i) => ({
      id: i.id || "",
      text: i.text,
      done: i.done
    }));
    if (target.isQueuedCreate) {
      const entry = app.outbox.find((o) => o.id === taskId && o.kind === "create_task");
      if (entry && entry.payload) {
        entry.payload.metadata = {
          ...entry.payload.metadata || {},
          checklist: cleanList,
          checklist_ordered: detailState.checklistOrdered
        };
        saveOutbox();
        render();
      }
      return;
    }
    const payload = {
      ops,
      actor: app.activeUser
    };
    syncLocalChecklistCache(taskId, cleanList, detailState.checklistOrdered);
    if (app.isOffline) {
      enqueueAction({ kind: "checklist_ops", taskId, payload });
      return;
    }
    checklistPendingByTask.set(taskId, (checklistPendingByTask.get(taskId) || 0) + 1);
    const run = async () => {
      try {
        if (app.isOffline) {
          enqueueAction({ kind: "checklist_ops", taskId, payload });
          return;
        }
        const updated = await api(
          `/api/tasks/${encodeURIComponent(taskId)}/checklist`,
          {
            method: "POST",
            body: JSON.stringify(payload)
          },
          8e3
        );
        if (updated && updated.metadata) {
          const isLastForTask = (checklistPendingByTask.get(taskId) || 1) <= 1;
          const serverList = Array.isArray(updated.metadata.checklist) ? updated.metadata.checklist.map((i) => ({ id: String(i.id || ""), text: String(i.text || ""), done: Boolean(i.done) })).filter((i) => i.text) : cleanList;
          const serverOrdered = Boolean(updated.metadata.checklist_ordered);
          if (detailState.target && detailState.target.id === taskId) {
            if (updated.updated_at) {
              detailState.target.loadedUpdatedAt = advanceUpdatedAt(
                detailState.target.loadedUpdatedAt,
                updated.updated_at
              );
            }
            if (isLastForTask) {
              detailState.checklist = serverList;
              detailState.checklistOrdered = serverOrdered;
              renderDetailChecklist();
            }
          }
          if (isLastForTask) {
            syncLocalChecklistCache(taskId, serverList, serverOrdered, updated.updated_at);
          } else {
            syncLocalTaskUpdatedAt(taskId, updated.updated_at);
          }
        }
      } catch (rawErr) {
        const err = rawErr;
        if (isConnectivityError(err)) {
          setOffline(true);
          enqueueAction({ kind: "checklist_ops", taskId, payload });
        } else {
          toast(`Error saving checklist: ${err.message}`);
        }
      } finally {
        const left = (checklistPendingByTask.get(taskId) || 1) - 1;
        if (left <= 0) {
          checklistPendingByTask.delete(taskId);
        } else {
          checklistPendingByTask.set(taskId, left);
        }
      }
    };
    const next = checklistChain.then(run, run);
    checklistChain = next;
    await next;
  }
  function renderDetailChecklist() {
    const box = byId("d-checklist-items");
    const footer = maybeById("d-checklist-footer");
    const clearBtn = maybeById("d-clear-checked-btn");
    document.querySelectorAll("#d-checklist-mode-seg .detail-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.cmode === (detailState.checklistOrdered ? "ordered" : "unordered"));
    });
    const newInp = maybeInputEl("d-checklist-new");
    if (newInp) {
      newInp.placeholder = detailState.checklistOrdered ? "Add step(s), comma-separated..." : "Add item(s), comma-separated...";
    }
    const doneCount = detailState.checklist.filter((i) => i.done).length;
    const uncheckedCount = detailState.checklist.filter((i) => !i.done && i.text.trim()).length;
    const isSavedTask = Boolean(
      detailState.target && detailState.target.mode === "edit" && detailState.target.kind === "task" && !detailState.target.isQueuedCreate && detailState.target.id
    );
    const showExplode = Boolean(detailState.target && detailState.target.kind === "task") && uncheckedCount > 0;
    const showClear = !detailState.checklistOrdered && doneCount > 0;
    const explodeBtn = maybeButtonEl("d-explode-checklist-btn");
    const checklistHint = maybeById("d-checklist-autosave-hint");
    if (checklistHint) checklistHint.style.display = isSavedTask ? "block" : "none";
    updateDetailTabBadges();
    if (footer) {
      footer.style.display = showClear || showExplode ? "flex" : "none";
    }
    if (clearBtn) {
      clearBtn.style.display = showClear ? "" : "none";
      clearBtn.textContent = `Clear checked (${doneCount})`;
    }
    if (explodeBtn) {
      explodeBtn.style.display = showExplode ? "" : "none";
      explodeBtn.disabled = !isSavedTask || app.isOffline;
      explodeBtn.style.opacity = !isSavedTask || app.isOffline ? "0.55" : "";
      if (!isSavedTask) {
        explodeBtn.textContent = "Turn into Project (save first)";
      } else {
        explodeBtn.textContent = (detailState.checklistOrdered ? `Turn into Project (${uncheckedCount} steps)\u2026` : `Turn into Project (${uncheckedCount})\u2026`) + (app.isOffline ? " (Offline)" : "");
      }
    }
    if (!detailState.checklist.length) {
      box.innerHTML = `<div style="font-size:13px;color:var(--muted);padding:6px 0;">No checklist items yet. Type above to add one (or comma-separate several).</div>`;
      return;
    }
    const indexed = detailState.checklist.map((item, idx) => ({ item, idx }));
    const renderRowText = (item, idx) => {
      if (detailState.editingChecklistIdx === idx) {
        return `<input id="checklist-edit-input" class="checklist-edit-input" type="text" value="${escapeHtml(item.text)}" data-keydown-action="checklist-edit-key" data-blur-action="commit-checklist-edit" data-idx="${idx}" />`;
      }
      return `<span data-action="toggle-checklist-item" data-idx="${idx}" style="cursor:pointer;">${escapeHtml(item.text)}</span>`;
    };
    const renderEditBtn = (idx) => detailState.editingChecklistIdx === idx ? "" : `<button type="button" class="mini-btn" style="padding:2px 6px;" data-action="start-edit-checklist-item" data-idx="${idx}" aria-label="Edit item" title="Edit">\u270E</button>`;
    if (detailState.checklistOrdered) {
      const lastIdx = detailState.checklist.length - 1;
      box.innerHTML = indexed.map(
        ({ item, idx }) => `
      <div class="checklist-row ${item.done ? "done" : ""}">
        <div class="checklist-step-num">${idx + 1}.</div>
        <input type="checkbox" ${item.done ? "checked" : ""} data-change-action="toggle-checklist-item" data-idx="${idx}" />
        ${renderRowText(item, idx)}
        ${renderEditBtn(idx)}
        <button type="button" class="mini-btn checklist-move-btn" ${idx === 0 ? "disabled" : ""} data-action="move-checklist-item" data-idx="${idx}" data-delta="-1" aria-label="Move up" title="Move up">\u2191</button>
        <button type="button" class="mini-btn checklist-move-btn" ${idx === lastIdx ? "disabled" : ""} data-action="move-checklist-item" data-idx="${idx}" data-delta="1" aria-label="Move down" title="Move down">\u2193</button>
        <button type="button" class="mini-btn" style="padding:2px 7px;" data-action="remove-checklist-item" data-idx="${idx}" aria-label="Remove">\xD7</button>
      </div>
    `
      ).join("");
      return;
    }
    const ordered = [...indexed.filter((x) => !x.item.done), ...indexed.filter((x) => x.item.done)];
    box.innerHTML = ordered.map(
      ({ item, idx }) => `
    <div class="checklist-row ${item.done ? "done" : ""}">
      <input type="checkbox" ${item.done ? "checked" : ""} data-change-action="toggle-checklist-item" data-idx="${idx}" />
      ${renderRowText(item, idx)}
      ${renderEditBtn(idx)}
      <button type="button" class="mini-btn" style="padding:2px 7px;" data-action="remove-checklist-item" data-idx="${idx}" aria-label="Remove">\xD7</button>
    </div>
  `
    ).join("");
  }
  function startEditChecklistItem(idx) {
    if (!detailState.checklist[idx]) return;
    detailState.editingChecklistIdx = idx;
    renderDetailChecklist();
    const inp = maybeInputEl("checklist-edit-input");
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  }
  function handleChecklistEditKey(event, idx) {
    if (event.key === "Enter") {
      event.preventDefault();
      commitChecklistEdit(idx);
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancelChecklistEdit();
    }
  }
  function cancelChecklistEdit() {
    if (detailState.editingChecklistIdx === null) return;
    detailState.editingChecklistIdx = null;
    renderDetailChecklist();
  }
  function commitChecklistEdit(idx) {
    if (detailState.editingChecklistIdx !== idx) return;
    const item = detailState.checklist[idx];
    const inp = maybeInputEl("checklist-edit-input");
    const nextText = inp ? inp.value.trim() : "";
    detailState.editingChecklistIdx = null;
    if (item && nextText && nextText !== item.text) {
      const oldText = item.text;
      item.text = nextText;
      renderDetailChecklist();
      persistChecklistOps([{ op: "rename", id: item.id || void 0, text: oldText, new_text: nextText }]);
    } else {
      renderDetailChecklist();
    }
  }
  function toggleChecklistOrdered(ordered) {
    const next = Boolean(ordered);
    if (next === detailState.checklistOrdered) return;
    detailState.checklistOrdered = next;
    renderDetailChecklist();
    persistChecklistOps([{ op: "set_ordered", ordered: detailState.checklistOrdered }]);
  }
  function moveChecklistItem(idx, delta) {
    const newIdx = idx + delta;
    if (newIdx < 0 || newIdx >= detailState.checklist.length) return;
    detailState.editingChecklistIdx = null;
    const item = detailState.checklist[idx];
    detailState.checklist.splice(idx, 1);
    detailState.checklist.splice(newIdx, 0, item);
    renderDetailChecklist();
    persistChecklistOps([{ op: "move", id: item.id || void 0, text: item.text, delta }]);
  }
  function addChecklistItem() {
    const inp = inputEl("d-checklist-new");
    const raw = inp.value.trim();
    if (!raw) return;
    const parts = raw.split(/[,\n]+/).map((s) => s.trim()).filter(Boolean);
    const ops = [];
    for (const text of parts) {
      const existing = detailState.checklist.find((i) => i.text.toLowerCase() === text.toLowerCase());
      if (existing) {
        if (existing.done) {
          existing.done = false;
          ops.push({ op: "add", id: existing.id || void 0, text });
        }
      } else {
        const cid = makeChecklistId();
        detailState.checklist.push({ id: cid, text, done: false });
        ops.push({ op: "add", id: cid, text });
      }
    }
    inp.value = "";
    if (ops.length) {
      renderDetailChecklist();
      persistChecklistOps(ops);
    }
    inp.focus();
  }
  function toggleChecklistItem(idx) {
    const item = detailState.checklist[idx];
    if (!item) return;
    detailState.editingChecklistIdx = null;
    item.done = !item.done;
    renderDetailChecklist();
    persistChecklistOps([{ op: "set_done", id: item.id || void 0, text: item.text, done: item.done }]);
  }
  function removeChecklistItem(idx) {
    const item = detailState.checklist[idx];
    if (!item) return;
    detailState.editingChecklistIdx = null;
    detailState.checklist.splice(idx, 1);
    renderDetailChecklist();
    persistChecklistOps([{ op: "remove", id: item.id || void 0, text: item.text }]);
  }
  function clearCheckedItems() {
    const checkedIds = detailState.checklist.filter((i) => i.done && i.id).map((i) => i.id);
    const before = detailState.checklist.length;
    detailState.checklist = detailState.checklist.filter((i) => !i.done);
    if (detailState.checklist.length !== before) {
      renderDetailChecklist();
      persistChecklistOps([{ op: "clear_checked", ids: checkedIds.length ? checkedIds : void 0 }]);
      toast("Cleared checked items");
    }
  }
  function syncBlockerContextControls() {
    const isSavedTask = Boolean(
      detailState.target && detailState.target.mode === "edit" && detailState.target.kind === "task" && !detailState.target.isQueuedCreate && detailState.target.id
    );
    const askBtn = maybeButtonEl("b-email-ask-agent-btn");
    if (askBtn) {
      const showAskBtn = isFeatureEnabled("agent") && isFeatureEnabled("gmail");
      askBtn.style.display = showAskBtn ? "" : "none";
      askBtn.disabled = !isSavedTask || app.isOffline;
      askBtn.style.opacity = !isSavedTask || app.isOffline ? "0.55" : "";
      if (!isSavedTask) {
        askBtn.textContent = "Ask Agent to set up email blocker (save first)";
      } else if (app.isOffline) {
        askBtn.textContent = "Ask Agent to set up email blocker\u2026 (Offline)";
      } else {
        askBtn.textContent = "Ask Agent to set up email blocker\u2026";
      }
    }
    const testBtn = maybeButtonEl("b-email-test-btn");
    if (testBtn) {
      testBtn.style.display = isFeatureEnabled("gmail") ? "" : "none";
      testBtn.disabled = app.isOffline;
      testBtn.textContent = app.isOffline ? "Offline" : "Test";
    }
    const blockerHint = maybeById("d-blockers-autosave-hint");
    if (blockerHint) blockerHint.style.display = isSavedTask ? "block" : "none";
  }
  function setBlockerType(type) {
    const req = type || "task";
    const t = req === "email" && !isFeatureEnabled("gmail") ? "task" : req;
    inputEl("b-type").value = t;
    document.querySelectorAll("#b-type-seg .detail-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.btype === t);
    });
    byId("b-task-wrap").style.display = t === "task" ? "block" : "none";
    byId("b-date-wrap").style.display = t === "date" ? "block" : "none";
    byId("b-email-wrap").style.display = t === "email" ? "block" : "none";
    syncBlockerContextControls();
  }
  function resetBlockerInputs() {
    detailState.selectedBlockerTaskId = null;
    detailState.selectedBlockerTaskTitle = "";
    inputEl("b-task-search").value = "";
    byId("b-task-selected").style.display = "none";
    byId("b-task-picker").style.display = "none";
    inputEl("b-date").value = "";
    inputEl("b-email-desc").value = "";
    inputEl("b-email-query").value = "";
    const testBox = maybeById("b-email-test-result");
    if (testBox) {
      testBox.style.display = "none";
      testBox.innerHTML = "";
    }
  }
  async function testEmailBlockerQuery(explicitQuery = null) {
    const q = (explicitQuery !== null ? explicitQuery : inputEl("b-email-query").value).trim();
    const box = maybeById("b-email-test-result");
    if (!q) {
      toast("Enter a Gmail query to test");
      return;
    }
    if (box) {
      box.style.display = "block";
      box.textContent = `Testing Gmail query: ${q} \u2026`;
    }
    try {
      const memberParam = app.activeUser ? `&member=${encodeURIComponent(app.activeUser)}` : "";
      const res = await api(
        `/api/gmail/test-query?q=${encodeURIComponent(q)}&max_results=3${memberParam}`,
        {},
        15e3
      );
      const matches = res.matches || [];
      if (box) {
        if (!matches.length) {
          box.innerHTML = `<strong>0 recent matches</strong> for <code>${escapeHtml(res.effective_query || q)}</code>`;
        } else {
          const lines = matches.map(
            (m) => `<div style="margin-top:3px;">\u2022 <strong>${escapeHtml(m.subject)}</strong> <span style="opacity:0.8;">(${escapeHtml(m.from)})</span></div>`
          ).join("");
          box.innerHTML = `<strong>${matches.length} recent match${matches.length === 1 ? "" : "es"}</strong> for <code>${escapeHtml(res.effective_query || q)}</code>${lines}`;
        }
      }
    } catch (rawErr) {
      const err = rawErr;
      if (box) {
        box.innerHTML = `<span style="color:var(--danger);">Test failed: ${escapeHtml(err.message)}</span>`;
      } else {
        toast(`Test failed: ${err.message}`);
      }
    }
  }
  async function editEmailBlockerQuery(depId) {
    const b = detailState.blockers.find((x) => x.id === depId);
    if (!b) return;
    const next = prompt("Edit Gmail query for this email blocker:", b.source_query || "");
    if (next === null) return;
    try {
      const updated = await api(`/api/dependencies/${encodeURIComponent(depId)}`, {
        method: "PATCH",
        body: JSON.stringify(buildDependencyUpdatePayload({ sourceQuery: next.trim(), actor: app.activeUser }))
      });
      b.source_query = updated.source_query || "";
      renderDetailBlockersRows();
      refresh();
      toast("Updated Gmail query");
    } catch (rawErr) {
      const err = rawErr;
      toast(`Error updating query: ${err.message}`);
    }
  }
  function toggleDownstreamPanel(forceOpen = null) {
    const panel = maybeById("d-downstream-panel");
    if (!panel) return;
    const open = forceOpen !== null ? forceOpen : !panel.classList.contains("open");
    panel.classList.toggle("open", open);
  }
  function renderDetailBlockersRows() {
    const listEl = byId("d-blockers-list");
    const total = detailState.blockers.length + detailState.pendingBlockers.length;
    detailState.blockersCount = total;
    updateDetailTabBadges();
    if (!total) {
      listEl.innerHTML = `<div style="font-size:13px;color:var(--muted);padding:6px 0;">No active blockers.</div>`;
      return;
    }
    const savedHtml = detailState.blockers.map((b) => {
      const isEmail = b.dep_type === "email";
      const queryLine = isEmail ? `<div style="margin-top:3px;font-size:12px;color:var(--muted);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all;">Query: ${b.source_query ? escapeHtml(b.source_query) : "(none)"}</div>` : "";
      const emailBtns = isEmail && b.id ? `<button type="button" class="mini-btn" style="padding:2px 7px;font-size:11px;" data-action="edit-email-blocker-query" data-id="${escapeHtml(b.id)}">Edit</button>` + (b.source_query ? `<button type="button" class="mini-btn" style="padding:2px 7px;font-size:11px;" data-action="test-email-blocker-query" data-query="${escapeHtml(b.source_query)}">Test</button>` : "") : "";
      return `
      <div class="checklist-row" style="align-items:flex-start;">
        <span style="flex:1;min-width:0;">${blockerTypeIcon(b.dep_type)}${idTag(b.id)} ${blockerLabelHtml(b, false)}${blockerStateNoteHtml(b)}${queryLine}</span>
        <div style="display:flex;gap:4px;flex-shrink:0;">
          ${emailBtns}
          ${b.id ? `<button type="button" class="mini-btn" style="padding:2px 7px;" data-action="open-clear-blocker-confirm" data-id="${escapeHtml(b.id)}" data-dep-type="${escapeHtml(b.dep_type)}" data-desc="${escapeHtml(b.description)}" aria-label="Clear blocker">\xD7</button>` : ""}
        </div>
      </div>`;
    }).join("");
    const pendingHtml = detailState.pendingBlockers.map((p, idx) => {
      const icon = p.payload.dep_type === "task_new" ? "\u{1F195}" : blockerTypeIcon(p.payload.dep_type);
      return `
    <div class="checklist-row">
      <span>${icon} ${escapeHtml(p.label)}</span>
      <button type="button" class="mini-btn" style="padding:2px 7px;" data-action="remove-pending-blocker" data-idx="${idx}" aria-label="Remove blocker">\xD7</button>
    </div>
  `;
    }).join("");
    listEl.innerHTML = savedHtml + pendingHtml;
    syncBlockerContextControls();
  }
  function removePendingBlocker(idx) {
    detailState.pendingBlockers.splice(idx, 1);
    if (detailState.target && detailState.target.isQueuedCreate) {
      const entry = app.outbox.find((o) => o.id === detailState.target?.id && o.kind === "create_task");
      if (entry) {
        entry.pendingBlockers = detailState.pendingBlockers.slice();
        saveOutbox();
      }
    }
    renderDetailBlockersRows();
  }
  function renderDetailBlockersList(item) {
    const downstreamBtn = maybeById("d-downstream-btn");
    const downstreamPanel = maybeById("d-downstream-panel");
    const unblocksListEl = byId("d-unblocks-list");
    detailState.blockers = (item && item.blockers || []).slice();
    const downstream = item && item.id ? (app.stateCache.allTasks || []).filter(
      (t) => (t.status === "todo" || t.status === "in_progress") && (t.blockers || []).some((b) => b.dep_type === "task" && b.target_task_id === item.id)
    ) : [];
    renderDetailBlockersRows();
    if (downstreamPanel) downstreamPanel.classList.remove("open");
    if (downstream.length) {
      if (downstreamBtn) {
        downstreamBtn.textContent = `\u{1F513} ${downstream.length}`;
        downstreamBtn.title = `Needed by ${downstream.length} task(s) \u2014 tap to view`;
        downstreamBtn.style.display = "inline-block";
      }
      unblocksListEl.innerHTML = downstream.map(
        (t) => `
      <div class="blocker-item" style="margin-bottom:6px;">
        <span data-action="open-detail" data-kind="task" data-id="${escapeHtml(t.id)}" style="cursor:pointer;color:var(--accent-text);font-weight:600;">\u2192 ${escapeHtml(t.title)}${idTag(t.id)}</span>
        ${scopeBadge(t.scope)}
      </div>
    `
      ).join("");
    } else {
      if (downstreamBtn) downstreamBtn.style.display = "none";
      unblocksListEl.innerHTML = "";
    }
  }
  function onBlockerTaskSearchInput() {
    if (detailState.selectedBlockerTaskId) {
      detailState.selectedBlockerTaskId = null;
      detailState.selectedBlockerTaskTitle = "";
      const sel = maybeById("b-task-selected");
      if (sel) {
        sel.style.display = "none";
        sel.textContent = "";
      }
    }
    renderBlockerTaskPicker();
  }
  function quickBlockerContextHint() {
    const parts = [];
    const projId = maybeInputEl("d-project")?.value || document.getElementById("d-project")?.value || "";
    if (projId) {
      const proj = (app.stateCache.projects || []).find((p) => p.id === projId);
      if (proj) parts.push(proj.title);
    }
    const scopeVal = document.getElementById("d-scope")?.value || app.activeUser;
    if (scopeVal) parts.push(scopeVal);
    return parts.length ? parts.join(" \xB7 ") : "";
  }
  function renderBlockerTaskPicker() {
    const picker = byId("b-task-picker");
    const raw = (inputEl("b-task-search").value || "").trim();
    const tokens = raw.toLowerCase().split(/\s+/).filter(Boolean);
    const { nextList, blockedList } = applyOutboxToView(
      app.stateCache.projects || [],
      app.stateCache.nextActions || [],
      app.stateCache.blockedTasks || [],
      app.stateCache.completedTasks || []
    );
    const me = app.activeUser.toLowerCase();
    const seen = /* @__PURE__ */ new Set();
    const candidates = [];
    for (const t of [...nextList, ...blockedList]) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      if (detailState.target && t.id === detailState.target.id) continue;
      if (t._queued) continue;
      const s = (t.scope || "").toLowerCase();
      if (s !== me && s !== "shared") continue;
      if (!tokens.length) {
        candidates.push({ t, score: 1 });
      } else {
        const res = scoreItemSearch(tokens, [
          { text: t.title, weight: 100, isTitle: true },
          { text: t.project_title || "", weight: 40, isTitle: false }
        ]);
        if (res) candidates.push({ t, score: res.score });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    const hasExactMatch = Boolean(raw) && candidates.some(({ t }) => t.title.trim().toLowerCase() === raw.toLowerCase());
    const hint = quickBlockerContextHint();
    const createRowHtml = raw && !hasExactMatch ? `<div class="picker-item" style="font-weight:600;color:var(--accent-text);border-bottom:${candidates.length ? "1px solid var(--border)" : "none"};" data-action="quick-create-blocker-task">+ Create "${escapeHtml(raw)}" as blocker${hint ? ` <span style="font-weight:400;color:var(--muted);">(${escapeHtml(hint)})</span>` : ""}</div>` : "";
    if (!raw && !candidates.length) {
      picker.style.display = "none";
      return;
    }
    if (!candidates.length && !createRowHtml) {
      picker.style.display = "block";
      picker.innerHTML = `<div class="picker-item" style="color:var(--muted);">No matching open tasks</div>`;
      return;
    }
    picker.style.display = "block";
    picker.innerHTML = createRowHtml + candidates.slice(0, 12).map(
      ({ t }) => `
    <div class="picker-item ${detailState.selectedBlockerTaskId === t.id ? "selected" : ""}" data-action="select-blocker-task" data-id="${escapeHtml(t.id)}" data-title="${escapeHtml(t.title)}">
      ${escapeHtml(t.title)}${idTag(t.id)}${t.project_title ? ` <span style="color:var(--muted);">(${escapeHtml(t.project_title)})</span>` : ""}
    </div>
  `
    ).join("");
  }
  function selectBlockerTask(taskId, title) {
    detailState.selectedBlockerTaskId = taskId;
    detailState.selectedBlockerTaskTitle = title;
    const sel = byId("b-task-selected");
    sel.textContent = `Selected: ${title}`;
    sel.style.display = "block";
    byId("b-task-picker").style.display = "none";
  }
  function autoGrow(el, maxPx = 140) {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, maxPx)}px`;
  }
  function resizeDetailHeaderFields() {
    requestAnimationFrame(() => {
      autoGrow(maybeById("d-title"), 220);
    });
  }
  function handleChatKeydown(e, inputId) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendAgentMessage(e, inputId);
    }
  }
  function launchAskOpenClawForEmailBlocker() {
    if (!detailState.target || detailState.target.mode !== "edit" || detailState.target.kind !== "task" || detailState.target.isQueuedCreate || !detailState.target.id) {
      toast("Save this task first to ask the Agent");
      return;
    }
    const taskId = detailState.target.id;
    const cached = (app.stateCache.allTasks || []).find((t) => t.id === taskId);
    const title = textareaEl("d-title").value.trim() || cached?.title || taskId;
    closeDetailModal(true);
    openChatSheet();
    const chatInput = textareaEl("chat-input");
    chatInput.value = `Block task "${title}" (${taskId}) until `;
    autoGrow(chatInput);
    setTimeout(() => {
      autoGrow(chatInput);
      chatInput.focus();
      chatInput.setSelectionRange(chatInput.value.length, chatInput.value.length);
    }, 60);
  }
  function askOpenClawForEmailBlocker() {
    if (!detailState.target || detailState.target.mode !== "edit" || detailState.target.kind !== "task" || detailState.target.isQueuedCreate || !detailState.target.id) {
      toast("Save this task first to ask the Agent");
      return;
    }
    if (app.isOffline) {
      toast("Asking the Agent requires a connection");
      return;
    }
    if (isDetailDirty()) {
      openDirtyExternalActionConfirm("ask_agent");
      return;
    }
    launchAskOpenClawForEmailBlocker();
  }
  function buildPendingBlockerPayload() {
    const depType = inputEl("b-type").value;
    if (!depType) return null;
    const payload = buildDependencyCreatePayload({
      depType,
      targetTaskId: depType === "task" ? detailState.selectedBlockerTaskId : null,
      unlockAt: depType === "date" ? inputEl("b-date").value : null,
      description: depType === "email" ? inputEl("b-email-desc").value : void 0,
      sourceQuery: depType === "email" ? inputEl("b-email-query").value : void 0,
      actor: app.activeUser
    });
    return payload;
  }
  var isSubmittingBlocker = false;
  function blockerPreviewLabel(payload) {
    if (payload.dep_type === "task") {
      return detailState.selectedBlockerTaskTitle || payload.target_task_id || "Task";
    }
    if (payload.dep_type === "date") {
      return `Until ${payload.unlock_at}`;
    }
    return payload.description || payload.source_query || "Email";
  }
  async function quickCreateBlockerTask() {
    if (isSubmittingBlocker) return;
    if (!detailState.target || detailState.target.kind !== "task") return;
    const title = (inputEl("b-task-search").value || "").trim();
    if (!title) {
      toast("Type a task name first");
      return;
    }
    const projId = selectEl("d-project").value || null;
    const scopeVal = selectEl("d-scope").value || app.activeUser;
    const priorityVal = selectEl("d-priority").value || "inherit";
    const dPlaceEl = document.getElementById("d-place");
    const placeVal = dPlaceEl && dPlaceEl.value && dPlaceEl.value !== "inherit" ? dPlaceEl.value : void 0;
    if (detailState.target.mode === "create" || detailState.target.isQueuedCreate || !detailState.target.id) {
      const depPayload = {
        dep_type: "task_new",
        title,
        project_id: projId,
        scope: scopeVal,
        priority: priorityVal,
        ...placeVal ? { place: placeVal } : {},
        actor: app.activeUser
      };
      const hint = quickBlockerContextHint();
      const label = hint ? `${title} \xB7 New task (${hint})` : `${title} \xB7 New task`;
      detailState.pendingBlockers.push({ payload: depPayload, label });
      if (detailState.target.isQueuedCreate) {
        const entry = app.outbox.find((o) => o.id === detailState.target?.id && o.kind === "create_task");
        if (entry) {
          entry.pendingBlockers = detailState.pendingBlockers.slice();
          saveOutbox();
        }
      }
      resetBlockerInputs();
      renderDetailBlockersRows();
      toast(`Staged "${title}" as new blocker`);
      return;
    }
    if (app.isOffline) {
      toast("Creating a new blocker task requires a connection");
      return;
    }
    const newTaskPayload = buildTaskCreatePayload({
      title,
      projectId: projId,
      scope: scopeVal,
      priority: priorityVal,
      place: placeVal || void 0,
      actor: app.activeUser
    });
    const btn = maybeButtonEl("b-add-task-btn");
    isSubmittingBlocker = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = "\u2026";
    }
    try {
      const createdTask = await api("/api/tasks", {
        method: "POST",
        body: JSON.stringify(newTaskPayload)
      });
      const depPayload = {
        dep_type: "task",
        target_task_id: createdTask.id,
        actor: app.activeUser
      };
      const taskId = detailState.target.id;
      const createdDep = await api(`/api/tasks/${encodeURIComponent(taskId)}/dependencies`, {
        method: "POST",
        body: JSON.stringify(depPayload)
      });
      detailState.blockers.push({
        id: createdDep && createdDep.id ? createdDep.id : "",
        task_id: taskId,
        dep_type: "task",
        description: createdDep && createdDep.description || createdTask.title || title,
        status: "pending"
      });
      resetBlockerInputs();
      renderDetailBlockersRows();
      toast(`Created "${title}" as blocker`);
      refresh();
    } catch (rawErr) {
      const err = rawErr;
      if (isConnectivityError(err)) {
        setOffline(true);
        toast("Creating a new blocker task requires a connection");
      } else {
        toast(`Error: ${err.message}`);
      }
    } finally {
      isSubmittingBlocker = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = "+ Add";
      }
    }
  }
  async function submitAddBlocker() {
    if (isSubmittingBlocker) return;
    if (!detailState.target || detailState.target.kind !== "task") return;
    const depType = inputEl("b-type").value;
    if (depType === "task" && !detailState.selectedBlockerTaskId) {
      const typed = (inputEl("b-task-search").value || "").trim();
      if (typed) {
        await quickCreateBlockerTask();
        return;
      }
    }
    const payload = buildPendingBlockerPayload();
    if (!payload) {
      if (depType === "task") toast("Type a task name or pick an existing task");
      else if (depType === "date") toast("Pick a date first");
      else toast("Enter a description or Gmail query, or tap Ask Agent");
      return;
    }
    const label = blockerPreviewLabel(payload);
    if (detailState.target.mode === "create" || detailState.target.isQueuedCreate || !detailState.target.id) {
      detailState.pendingBlockers.push({ payload, label });
      if (detailState.target.isQueuedCreate) {
        const entry = app.outbox.find((o) => o.id === detailState.target?.id && o.kind === "create_task");
        if (entry) {
          entry.pendingBlockers = detailState.pendingBlockers.slice();
          saveOutbox();
        }
      }
      resetBlockerInputs();
      renderDetailBlockersRows();
      return;
    }
    const taskId = detailState.target.id;
    if (app.isOffline) {
      enqueueAction({
        kind: "add_dependency",
        taskId,
        payload
      });
      detailState.pendingBlockers.push({ payload, label: `${label} (queued)` });
      resetBlockerInputs();
      renderDetailBlockersRows();
      toast("Blocker queued offline");
      render();
      return;
    }
    const btn = maybeButtonEl(`b-add-${depType}-btn`);
    isSubmittingBlocker = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = "\u2026";
    }
    try {
      const created = await api(`/api/tasks/${encodeURIComponent(taskId)}/dependencies`, {
        method: "POST",
        body: JSON.stringify(payload)
      });
      detailState.blockers.push({
        id: created && created.id ? created.id : "",
        task_id: taskId,
        dep_type: payload.dep_type,
        description: created && created.description || label,
        status: "pending"
      });
      resetBlockerInputs();
      renderDetailBlockersRows();
      toast("Blocker added");
      refresh();
    } catch (rawErr) {
      const err = rawErr;
      if (isConnectivityError(err)) {
        setOffline(true);
        enqueueAction({
          kind: "add_dependency",
          taskId,
          payload
        });
        detailState.pendingBlockers.push({ payload, label: `${label} (queued)` });
        resetBlockerInputs();
        renderDetailBlockersRows();
        toast("Blocker queued offline");
        render();
      } else {
        toast(`Error: ${err.message}`);
      }
    } finally {
      isSubmittingBlocker = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = "+ Add";
      }
    }
  }

  // src/household/static/ui/ts/detail-modal.ts
  var detailScopeTouched = false;
  var detailInitialRemindValue = "";
  function setDetailScopeTouched(val) {
    detailScopeTouched = val;
  }
  function defaultScopeForProject(projectId) {
    if (projectId) {
      const proj = (app.stateCache.projects || []).find((p) => p.id === projectId);
      if (proj && (proj.scope || "").toLowerCase() === getSharedScopeName().toLowerCase()) {
        return getSharedScopeName();
      }
    }
    return app.activeUser;
  }
  function syncPlaceControls(taskPlaceVal = null, projectPlaceVal = null) {
    const places = getConfiguredPlaces();
    const dpSel = document.getElementById("dp-place");
    if (dpSel) {
      const prev = projectPlaceVal !== null ? projectPlaceVal : dpSel.value;
      dpSel.innerHTML = `<option value="">Anywhere</option>` + places.map((pl) => `<option value="${escapeHtml(pl.slug)}">${escapeHtml(pl.label)} only</option>`).join("");
      dpSel.value = prev || "";
    }
    const dSel = document.getElementById("d-place");
    if (dSel) {
      const prev = taskPlaceVal !== null ? taskPlaceVal : dSel.value;
      const projId = selectEl("d-project").value;
      const proj = projId ? (app.stateCache.projects || []).find((p) => p.id === projId) : null;
      const projPlace = proj && proj.place ? placeLabel(proj.place) : "Anywhere";
      const inheritLabel = projId ? `Project (${projPlace})` : "Anywhere";
      dSel.innerHTML = `<option value="inherit">${escapeHtml(inheritLabel)}</option><option value="any">Anywhere (override)</option>` + places.map((pl) => `<option value="${escapeHtml(pl.slug)}">${escapeHtml(pl.label)} only</option>`).join("");
      dSel.value = prev || "inherit";
    }
  }
  function syncOpenProjectBtn() {
    const btn = maybeButtonEl("d-project-open-btn");
    if (!btn) return;
    const projId = selectEl("d-project").value;
    btn.disabled = !projId;
    const label = isListProject(projId) ? "Open list" : "Open project";
    btn.title = projId ? label : "No project selected";
    btn.setAttribute("aria-label", projId ? label : "No project selected");
  }
  function syncListItemChrome(isListItem) {
    const deferWrap = maybeById("d-defer-wrap");
    const placeWrap = maybeById("d-place-wrap");
    const presenceOn = isFeatureEnabled("presence");
    if (deferWrap) deferWrap.style.display = isListItem ? "none" : "block";
    if (placeWrap) {
      placeWrap.style.display = presenceOn ? "" : "none";
      placeWrap.style.gridColumn = isListItem ? "1 / -1" : "";
    }
    const projLabel = document.querySelector('label[for="d-project"]');
    if (projLabel) projLabel.textContent = isListItem ? "List" : "Project / List";
    syncOpenProjectBtn();
    const tabsBar = maybeById("d-tabs");
    if (tabsBar) tabsBar.style.gridTemplateColumns = isListItem ? "repeat(2, 1fr)" : "repeat(4, 1fr)";
    const blockersTab = document.querySelector('#d-tabs .detail-tab[data-dtab="blockers"]');
    const scheduleTab = document.querySelector('#d-tabs .detail-tab[data-dtab="schedule"]');
    if (blockersTab) blockersTab.style.display = isListItem ? "none" : "";
    if (scheduleTab) scheduleTab.style.display = isListItem ? "none" : "";
    if (isListItem && (detailState.activeTab === "blockers" || detailState.activeTab === "schedule")) {
      setDetailTab("notes");
    }
  }
  var initialDraftSig = "";
  function computeDetailDraftSig() {
    const target = detailState.target;
    if (!target) return "";
    const base = {
      kind: target.kind,
      mode: target.mode,
      title: textareaEl("d-title").value.trim(),
      notes: textareaEl("d-notes").value
    };
    if (target.kind === "project") {
      const dpPlaceEl = document.getElementById("dp-place");
      return JSON.stringify({
        ...base,
        scope: selectEl("dp-scope").value,
        priority: selectEl("dp-priority").value,
        type: selectEl("dp-type").value,
        status: selectEl("dp-status").value,
        place: dpPlaceEl ? dpPlaceEl.value : ""
      });
    }
    const dPlaceEl = document.getElementById("d-place");
    const dStatusEl = document.getElementById("d-status");
    const taskState = {
      ...base,
      scope: selectEl("d-scope").value,
      priority: selectEl("d-priority").value,
      status: dStatusEl ? dStatusEl.value : "todo",
      project: selectEl("d-project").value,
      due: inputEl("d-due").value,
      defer: inputEl("d-defer").value,
      remind: inputEl("d-remind").value,
      place: dPlaceEl ? dPlaceEl.value : "",
      repeat: readRepeatFromForm("d"),
      tags: detailState.tags.slice()
    };
    if (target.mode === "create") {
      taskState.checklist = detailState.checklist;
      taskState.checklistOrdered = detailState.checklistOrdered;
      taskState.pendingBlockers = detailState.pendingBlockers;
    }
    return JSON.stringify(taskState);
  }
  function isDetailDirty() {
    if (!detailState.target) return false;
    return computeDetailDraftSig() !== initialDraftSig;
  }
  function syncDetailSaveButtonLabel() {
    const saveBtn = maybeButtonEl("d-save-btn");
    if (!saveBtn || isSubmittingDetail) return;
    const target = detailState.target;
    if (!target || target.mode !== "create") {
      saveBtn.textContent = "Save";
      return;
    }
    const uiKind = selectEl("d-kind").value;
    if (uiKind === "list") {
      saveBtn.textContent = "Create List";
    } else if (uiKind === "project") {
      saveBtn.textContent = "Create Project";
    } else {
      saveBtn.textContent = isListProject(selectEl("d-project").value) ? "Create Item" : "Create Task";
    }
  }
  function openDirtyExternalActionConfirm(action) {
    const target = detailState.target;
    if (!target || !target.id) return;
    detailState.pendingConfirmAction = {
      type: "dirty_external_action",
      id: target.id,
      externalAction: action
    };
    const confirmTitle = byId("confirm-title");
    confirmTitle.textContent = "Unsaved changes";
    confirmTitle.style.color = "var(--text)";
    byId("confirm-message").textContent = action === "ask_agent" ? "Save your edits before opening the Agent, or discard them and continue?" : "Save your edits before turning this checklist into a project, or discard them and continue?";
    byId("confirm-cascade-wrap").style.display = "none";
    const cancelBtn = maybeButtonEl("confirm-cancel-btn");
    if (cancelBtn) cancelBtn.textContent = "Cancel";
    const secBtn = maybeButtonEl("confirm-secondary-btn");
    if (secBtn) {
      secBtn.textContent = "Discard & Continue";
      secBtn.style.display = "inline-block";
    }
    const btn = maybeButtonEl("confirm-primary-btn");
    if (btn) {
      btn.textContent = "Save & Continue";
      btn.style.background = "var(--accent)";
    }
    byId("confirm-modal").classList.add("open");
  }
  function localYmdOffset(days) {
    const d = /* @__PURE__ */ new Date();
    d.setDate(d.getDate() + days);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }
  function syncHideUntilDueUI() {
    const dueEl = maybeInputEl("d-due");
    const deferEl = maybeInputEl("d-defer");
    const wrap = maybeById("d-also-due-wrap");
    const cb = maybeInputEl("d-also-due");
    const sameBtn = maybeById("d-due-same-btn");
    if (!dueEl || !deferEl) return;
    const due = dueEl.value;
    const defer = deferEl.value;
    if (wrap) wrap.style.display = defer ? "flex" : "none";
    if (cb) cb.checked = Boolean(defer && due === defer);
    if (sameBtn) sameBtn.style.display = defer && due !== defer ? "inline" : "none";
  }
  function setDetailDeferQuick(days) {
    const deferEl = maybeInputEl("d-defer");
    if (!deferEl) return;
    const cb = maybeInputEl("d-also-due");
    const dueEl = maybeInputEl("d-due");
    const prevDefer = deferEl.value;
    const wasSynced = Boolean(cb?.checked || prevDefer && dueEl && dueEl.value === prevDefer);
    const nextDefer = localYmdOffset(days);
    deferEl.value = nextDefer;
    if (wasSynced && dueEl) {
      dueEl.value = nextDefer;
    }
    syncHideUntilDueUI();
    updateDetailTabBadges();
  }
  function setBlockerDateQuick(days) {
    const bDateEl = maybeInputEl("b-date");
    if (!bDateEl) return;
    bDateEl.value = localYmdOffset(days);
  }
  function onDetailDeferChange() {
    const dueEl = maybeInputEl("d-due");
    const deferEl = maybeInputEl("d-defer");
    const cb = maybeInputEl("d-also-due");
    if (!dueEl || !deferEl) return;
    if (cb?.checked) {
      dueEl.value = deferEl.value;
    }
    syncHideUntilDueUI();
    updateDetailTabBadges();
  }
  function onToggleAlsoDue(checked) {
    const dueEl = maybeInputEl("d-due");
    const deferEl = maybeInputEl("d-defer");
    if (!dueEl || !deferEl) return;
    const defer = deferEl.value;
    if (checked && defer) {
      dueEl.value = defer;
    } else if (!checked && defer && dueEl.value === defer) {
      dueEl.value = "";
    }
    syncHideUntilDueUI();
    updateDetailTabBadges();
  }
  function onDetailDueChange() {
    syncHideUntilDueUI();
    updateDetailTabBadges();
  }
  function copyDeferToDue() {
    const dueEl = maybeInputEl("d-due");
    const deferEl = maybeInputEl("d-defer");
    if (!dueEl || !deferEl || !deferEl.value) return;
    dueEl.value = deferEl.value;
    syncHideUntilDueUI();
    updateDetailTabBadges();
  }
  async function syncRemindWarningUI() {
    const warnEl = maybeById("d-remind-warn");
    const remindEl = maybeInputEl("d-remind");
    if (!warnEl || !remindEl) return;
    const val = remindEl.value.trim();
    if (!val) {
      warnEl.style.display = "none";
      return;
    }
    const hasSub = await hasLocalPushSubscription();
    if (remindEl.value.trim() !== val) return;
    warnEl.style.display = hasSub ? "none" : "block";
  }
  function onDetailRemindChange() {
    updateDetailTabBadges();
    syncRemindWarningUI();
  }
  function onDetailProjectChange() {
    syncPriorityInheritLabel();
    syncPlaceControls();
    const projId = selectEl("d-project").value;
    const inList = isListProject(projId);
    if (detailState.target && detailState.target.kind === "task") {
      syncListItemChrome(inList);
    }
    if (detailState.target && detailState.target.mode === "create") {
      if (!detailScopeTouched) {
        selectEl("d-scope").value = defaultScopeForProject(projId);
      }
      if (detailState.target.kind === "task") {
        const taskOpt = selectEl("d-kind").querySelector('option[value="task"]');
        if (taskOpt) taskOpt.textContent = inList ? "Item" : "Task";
        byId("detail-heading").textContent = "Add";
        textareaEl("d-title").placeholder = inList ? "Item name" : "What needs to happen?";
      }
      syncDetailSaveButtonLabel();
    }
  }
  function setDetailPriority(val) {
    const sel = selectEl("d-priority");
    const projId = selectEl("d-project").value;
    const desired = val || "inherit";
    syncPriorityInheritLabel();
    sel.value = !projId && desired === "inherit" ? "medium" : desired;
  }
  function syncPriorityInheritLabel() {
    const projId = selectEl("d-project").value;
    const sel = selectEl("d-priority");
    const inheritOpt = sel.querySelector('option[value="inherit"]');
    let projPrio = "medium";
    if (projId) {
      const proj = (app.stateCache.projects || []).find((p) => p.id === projId);
      projPrio = (proj && proj.priority ? proj.priority : "medium").toLowerCase();
    }
    if (inheritOpt) {
      if (projId) {
        const shortLabel = projPrio === "high" ? "High" : projPrio === "low" ? "Low" : "Med";
        inheritOpt.textContent = `${isListProject(projId) ? "List" : "Project"} (${shortLabel})`;
        inheritOpt.hidden = false;
        inheritOpt.disabled = false;
      } else {
        inheritOpt.hidden = true;
        inheritOpt.disabled = true;
        if (sel.value === "inherit") {
          sel.value = "medium";
        }
      }
    }
  }
  var notesEditing = true;
  function toggleNotesEdit(forceEdit = null) {
    const textarea = textareaEl("d-notes");
    const preview = byId("d-notes-preview");
    const btn = byId("d-notes-toggle");
    const hasNotes = Boolean(textarea.value.trim());
    notesEditing = forceEdit !== null ? forceEdit : !notesEditing;
    if (!hasNotes) notesEditing = true;
    if (notesEditing) {
      preview.style.display = "none";
      textarea.style.display = "block";
      btn.style.display = hasNotes ? "inline-block" : "none";
      btn.textContent = "Preview";
    } else {
      preview.innerHTML = renderMarkdown(textarea.value);
      preview.style.display = "block";
      textarea.style.display = "none";
      btn.style.display = "inline-block";
      btn.textContent = "Edit";
    }
  }
  function visibleProjectsForUser(includeProjectId = null) {
    const me = app.activeUser.toLowerCase();
    return (app.stateCache.projects || []).filter((p) => {
      const s = (p.scope || "").toLowerCase();
      return s === me || s === "shared" || Boolean(includeProjectId && p.id === includeProjectId);
    });
  }
  function isListProject(projectId) {
    if (!projectId) return false;
    const proj = (app.stateCache.projects || []).find((p) => p.id === projectId);
    return Boolean(proj && proj.status === "list");
  }
  function onDetailProjectTypeChange() {
    const isList = selectEl("dp-type").value === "list";
    byId("dp-status-wrap").style.display = isList ? "none" : "block";
    const typeWrap = byId("dp-type-wrap");
    typeWrap.style.gridColumn = isList ? "1 / -1" : "";
    if (detailState.target && detailState.target.mode === "edit" && detailState.target.kind === "project") {
      const id = detailState.target.id || "";
      byId("detail-heading").innerHTML = `${isList ? "List" : "Project"}${idTag(id)}`;
      textareaEl("d-title").placeholder = isList ? "List name" : "Project name";
    }
  }
  function syncUnifiedKind() {
    if (!detailState.target || detailState.target.mode !== "create") return;
    const uiKind = selectEl("d-kind").value;
    const isProjLike = uiKind === "project" || uiKind === "list";
    detailState.target.kind = isProjLike ? "project" : "task";
    byId("detail-heading").textContent = "Add";
    const taskOpt = selectEl("d-kind").querySelector('option[value="task"]');
    if (uiKind === "list") {
      if (taskOpt) taskOpt.textContent = "Task";
      selectEl("dp-type").value = "list";
      textareaEl("d-title").placeholder = "List name";
    } else if (uiKind === "project") {
      if (taskOpt) taskOpt.textContent = "Task";
      selectEl("dp-type").value = "project";
      selectEl("dp-status").value = "active";
      textareaEl("d-title").placeholder = "Project name";
    } else {
      const inList = isListProject(selectEl("d-project").value);
      if (taskOpt) taskOpt.textContent = inList ? "Item" : "Task";
      textareaEl("d-title").placeholder = inList ? "Item name" : "What needs to happen?";
      syncListItemChrome(inList);
    }
    byId("d-task-quick-props").style.display = isProjLike ? "none" : "block";
    byId("d-project-meta-fields").style.display = isProjLike ? "grid" : "none";
    byId("dp-type-wrap").style.display = "none";
    byId("dp-status-wrap").style.display = "none";
    if (isProjLike) setDetailTab("notes");
    syncBlockerContextControls();
    syncDetailSaveButtonLabel();
  }
  async function undoLastRepeatCompletion() {
    if (!detailState.target || detailState.target.mode !== "edit" || detailState.target.kind !== "task" || !detailState.target.id) {
      return;
    }
    const taskId = detailState.target.id;
    closeDetailModal(true);
    await reopenTask(taskId);
  }
  function openAddModal(forcedKind = null, preselectedProjectId = null) {
    const inferredProjectId = preselectedProjectId || (!forcedKind && app.filterState.projectId ? app.filterState.projectId : null);
    const inferredTags = !forcedKind && app.filterState.tags.length ? app.filterState.tags.slice() : [];
    const uiKind = forcedKind || (hasActiveFilter() ? "task" : app.activeTab === "lists" ? "list" : app.activeTab === "projects" ? "project" : "task");
    const kind = uiKind === "project" || uiKind === "list" ? "project" : "task";
    detailState.target = { mode: "create", kind, id: null };
    byId("d-kind-wrap").style.display = "block";
    selectEl("d-kind").value = uiKind;
    byId("d-delete-btn").style.display = "none";
    const dpTasksBtn = maybeById("dp-tasks-btn");
    if (dpTasksBtn) dpTasksBtn.style.display = "none";
    byId("detail-heading").textContent = "Add";
    textareaEl("d-title").value = "";
    textareaEl("d-notes").value = "";
    toggleNotesEdit(true);
    const warnBox = byId("d-warnings");
    warnBox.innerHTML = "";
    warnBox.classList.remove("visible");
    selectEl("dp-scope").value = app.activeUser;
    selectEl("dp-priority").value = "medium";
    selectEl("dp-type").value = uiKind === "list" ? "list" : "project";
    selectEl("dp-status").value = "active";
    byId("dp-type-wrap").style.display = "none";
    byId("dp-status-wrap").style.display = "none";
    const projSel = selectEl("d-project");
    projSel.innerHTML = `<option value="">None</option>` + visibleProjectsForUser(inferredProjectId).map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)} (${escapeHtml(p.scope)})</option>`).join("");
    projSel.value = inferredProjectId || "";
    detailScopeTouched = false;
    selectEl("d-scope").value = defaultScopeForProject(inferredProjectId);
    setDetailPriority("inherit");
    const dStatusCreateEl = document.getElementById("d-status");
    if (dStatusCreateEl) dStatusCreateEl.value = "todo";
    syncPlaceControls("inherit", "");
    syncListItemChrome(isListProject(inferredProjectId));
    inputEl("d-defer").value = "";
    inputEl("d-due").value = "";
    syncHideUntilDueUI();
    inputEl("d-remind").value = "";
    detailInitialRemindValue = "";
    syncRemindWarningUI();
    writeRepeatToForm("d", null);
    const lastDoneRow = maybeById("d-last-done-row");
    if (lastDoneRow) lastDoneRow.style.display = "none";
    detailState.pendingBlockers = [];
    resetBlockerInputs();
    setBlockerType("task");
    renderDetailBlockersList(null);
    detailState.checklist = [];
    detailState.editingChecklistIdx = null;
    detailState.checklistOrdered = false;
    detailState.tags = inferredTags;
    renderDetailTags();
    const tagAddInp = maybeInputEl("d-tag-input");
    if (tagAddInp) tagAddInp.value = "";
    hideTagSuggestions();
    inputEl("d-checklist-new").value = "";
    renderDetailChecklist();
    setDetailTab("notes");
    updateDetailTabBadges();
    syncUnifiedKind();
    byId("detail-modal").classList.add("open");
    initialDraftSig = computeDetailDraftSig();
    resizeDetailHeaderFields();
    setTimeout(() => textareaEl("d-title").focus(), 40);
  }
  function openDetailModal(kind, id, opts = {}) {
    const { projList, nextList, blockedList, doneList } = applyOutboxToView(
      app.stateCache.projects || [],
      app.stateCache.nextActions || [],
      app.stateCache.blockedTasks || [],
      app.stateCache.completedTasks || []
    );
    const foundProject = kind === "project" ? projList.find((p) => p.id === id) : void 0;
    const foundTask = kind === "task" ? nextList.find((t) => t.id === id) || blockedList.find((t) => t.id === id) || doneList.find((t) => t.id === id) || (app.stateCache.allTasks || []).find((t) => t.id === id) : void 0;
    const item = kind === "project" ? foundProject : foundTask;
    if (!item) {
      toast("Item not found");
      return;
    }
    const isQueuedCreate = Boolean(id && String(id).startsWith("q-"));
    detailState.target = {
      mode: "edit",
      kind,
      id,
      isQueuedCreate,
      loadedUpdatedAt: item.updated_at || null
    };
    byId("d-kind-wrap").style.display = "none";
    byId("d-delete-btn").style.display = "inline-block";
    const isEditingList = kind === "project" && item.status === "list";
    const isListTask = kind === "task" && isListProject(item.project_id);
    byId("detail-heading").innerHTML = `${isEditingList ? "List" : kind === "project" ? "Project" : isListTask ? "Item" : "Task"}${idTag(id)}`;
    const dTitleEl = textareaEl("d-title");
    dTitleEl.placeholder = isEditingList ? "List name" : kind === "project" ? "Project name" : isListTask ? "Item name" : "What needs to happen?";
    dTitleEl.value = item.title || "";
    const notesText = item.metadata && item.metadata.notes || item.description || "";
    textareaEl("d-notes").value = notesText;
    toggleNotesEdit(!notesText.trim());
    const warnBox = byId("d-warnings");
    const warnings = kind === "task" ? item.constraint_warnings || [] : [];
    if (warnings.length) {
      warnBox.innerHTML = warnings.map((w) => `<div>\u26A0 ${escapeHtml(w)}</div>`).join("");
      warnBox.classList.add("visible");
    } else {
      warnBox.innerHTML = "";
      warnBox.classList.remove("visible");
    }
    const taskQuickProps = byId("d-task-quick-props");
    const projMetaFields = byId("d-project-meta-fields");
    const dpTasksBtn = maybeById("dp-tasks-btn");
    if (kind === "task") {
      const taskItem = item;
      if (dpTasksBtn) dpTasksBtn.style.display = "none";
      taskQuickProps.style.display = "block";
      projMetaFields.style.display = "none";
      const projSel = selectEl("d-project");
      projSel.innerHTML = `<option value="">None</option>` + visibleProjectsForUser(taskItem.project_id).map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)} (${escapeHtml(p.scope)})</option>`).join("");
      projSel.value = taskItem.project_id || "";
      selectEl("d-scope").value = taskItem.scope || app.activeUser;
      setDetailPriority(taskItem.priority || "inherit");
      const dStatusEditEl = document.getElementById("d-status");
      if (dStatusEditEl) dStatusEditEl.value = taskItem.status === "on_hold" ? "on_hold" : "todo";
      syncPlaceControls(taskItem.place || "inherit", null);
      syncListItemChrome(isListTask);
      inputEl("d-defer").value = (taskItem.defer_until || "").slice(0, 10);
      inputEl("d-due").value = (taskItem.due_at || "").slice(0, 10);
      syncHideUntilDueUI();
      const remindInputVal = isoToLocalInputValue(taskItem.remind_at);
      inputEl("d-remind").value = remindInputVal;
      detailInitialRemindValue = remindInputVal;
      syncRemindWarningUI();
      writeRepeatToForm("d", taskItem.recurrence);
      const lastDoneRow = maybeById("d-last-done-row");
      const lastDoneText = maybeById("d-last-done-text");
      const undoRollBtn = maybeById("d-undo-roll-btn");
      if (lastDoneRow && lastDoneText && undoRollBtn) {
        if (taskItem.last_completed_at) {
          lastDoneText.textContent = `Last done: ${taskItem.last_completed_at.slice(0, 10)}`;
          undoRollBtn.style.display = taskItem.can_undo_roll ? "inline-block" : "none";
          lastDoneRow.style.display = "flex";
        } else {
          lastDoneRow.style.display = "none";
        }
      }
      const queuedEntry = isQueuedCreate ? app.outbox.find((o) => o.id === id && o.kind === "create_task") : null;
      detailState.pendingBlockers = queuedEntry && Array.isArray(queuedEntry.pendingBlockers) ? queuedEntry.pendingBlockers.map((pb) => ({
        payload: pb.payload || pb,
        label: pb.label || ""
      })) : [];
      resetBlockerInputs();
      setBlockerType("task");
      renderDetailBlockersList(taskItem);
      if (opts && opts.expandDownstream) {
        toggleDownstreamPanel(true);
      }
      const rawList = taskItem.metadata && Array.isArray(taskItem.metadata.checklist) ? taskItem.metadata.checklist : [];
      detailState.checklist = rawList.map((i) => ({ id: String(i.id || ""), text: String(i.text || ""), done: Boolean(i.done) })).filter((i) => i.text);
      detailState.checklistOrdered = Boolean(taskItem.metadata && taskItem.metadata.checklist_ordered);
      detailState.tags = getTaskTags(taskItem);
      renderDetailTags();
      const tagEditInp = maybeInputEl("d-tag-input");
      if (tagEditInp) tagEditInp.value = "";
      hideTagSuggestions();
      inputEl("d-checklist-new").value = "";
      renderDetailChecklist();
      updateDetailTabBadges();
      const hasDetailedNotes = Boolean(notesText.trim());
      if (detailState.checklist.length > 0) {
        setDetailTab("checklist");
      } else if (!hasDetailedNotes && (taskItem.blockers || []).length > 0) {
        setDetailTab("blockers");
      } else {
        setDetailTab("notes");
      }
    } else {
      const projItem = item;
      taskQuickProps.style.display = "none";
      projMetaFields.style.display = "grid";
      selectEl("dp-scope").value = projItem.scope || app.activeUser;
      selectEl("dp-priority").value = projItem.priority || "medium";
      syncPlaceControls(null, projItem.place || "");
      const isList = projItem.status === "list";
      selectEl("dp-type").value = isList ? "list" : "project";
      selectEl("dp-status").value = isList ? "active" : projItem.status || "active";
      byId("dp-type-wrap").style.display = "block";
      byId("dp-type-wrap").style.gridColumn = isList ? "1 / -1" : "";
      byId("dp-status-wrap").style.display = isList ? "none" : "block";
      if (dpTasksBtn) {
        if (!isQueuedCreate) {
          const openCount = (app.stateCache.allTasks || []).filter(
            (t) => t.project_id === projItem.id && (t.status === "todo" || t.status === "in_progress" || t.status === "on_hold")
          ).length;
          dpTasksBtn.textContent = `${projItem.status === "list" ? "Items" : "Tasks"} (${openCount})`;
          dpTasksBtn.style.display = "inline-block";
        } else {
          dpTasksBtn.style.display = "none";
        }
      }
      const downstreamBtn = maybeById("d-downstream-btn");
      if (downstreamBtn) downstreamBtn.style.display = "none";
      toggleDownstreamPanel(false);
      setDetailTab("notes");
    }
    syncBlockerContextControls();
    syncDetailSaveButtonLabel();
    byId("detail-modal").classList.add("open");
    initialDraftSig = computeDetailDraftSig();
    resizeDetailHeaderFields();
  }
  function openTasksFromProjectModal() {
    if (!detailState.target || detailState.target.kind !== "project" || !detailState.target.id) return;
    const pid = detailState.target.id;
    closeDetailModal(true);
    openProjectTasks(pid);
  }
  function openProjectFromTaskDetail() {
    const pid = selectEl("d-project").value;
    if (!pid) return;
    if (isDetailDirty()) {
      detailState.pendingConfirmAction = { type: "discard_detail", projectId: pid };
      const confirmTitle = byId("confirm-title");
      confirmTitle.textContent = "Discard changes?";
      confirmTitle.style.color = "var(--text)";
      byId("confirm-message").textContent = "You have unsaved edits. Discard them and jump to the project?";
      byId("confirm-cascade-wrap").style.display = "none";
      const cancelBtn = maybeButtonEl("confirm-cancel-btn");
      if (cancelBtn) cancelBtn.textContent = "Keep Editing";
      const secBtn = maybeButtonEl("confirm-secondary-btn");
      if (secBtn) secBtn.style.display = "none";
      const btn = maybeButtonEl("confirm-primary-btn");
      if (btn) {
        btn.textContent = "Discard & Open";
        btn.style.background = "var(--danger)";
      }
      byId("confirm-modal").classList.add("open");
      return;
    }
    closeDetailModal(true);
    openDetailModal("project", pid);
  }
  function closeDetailModal(force = false) {
    if (!force && isDetailDirty()) {
      detailState.pendingConfirmAction = { type: "discard_detail" };
      const confirmTitle = byId("confirm-title");
      confirmTitle.textContent = "Discard changes?";
      confirmTitle.style.color = "var(--text)";
      byId("confirm-message").textContent = "You have unsaved edits. Discard them and close?";
      byId("confirm-cascade-wrap").style.display = "none";
      const cancelBtn = maybeButtonEl("confirm-cancel-btn");
      if (cancelBtn) cancelBtn.textContent = "Keep Editing";
      const secBtn = maybeButtonEl("confirm-secondary-btn");
      if (secBtn) secBtn.style.display = "none";
      const btn = maybeButtonEl("confirm-primary-btn");
      if (btn) {
        btn.textContent = "Discard";
        btn.style.background = "var(--danger)";
      }
      byId("confirm-modal").classList.add("open");
      return;
    }
    byId("detail-modal").classList.remove("open");
    detailState.target = null;
    initialDraftSig = "";
  }
  function openDeleteConfirm() {
    const target = detailState.target;
    if (!target) return;
    const title = textareaEl("d-title").value.trim() || "this item";
    const isProject = target.kind === "project";
    detailState.pendingConfirmAction = { type: "delete" };
    const confirmTitle = byId("confirm-title");
    confirmTitle.textContent = isProject ? "Move Project to Trash?" : "Move Task to Trash?";
    confirmTitle.style.color = "var(--danger)";
    const cascadeWrap = byId("confirm-cascade-wrap");
    const cascadeBox = inputEl("confirm-cascade");
    cascadeBox.checked = false;
    if (isProject) {
      const taskCount = (app.stateCache.allTasks || []).filter((t) => t.project_id === target.id).length;
      byId("confirm-message").textContent = taskCount ? `Move "${title}" to Trash? Its ${taskCount} task(s) will be kept as standalone tasks unless you check the box below. You can restore it anytime from Preferences \u2192 Trash.` : `Move the empty project "${title}" to Trash? You can restore it anytime from Preferences \u2192 Trash.`;
      if (cascadeWrap.lastChild) {
        cascadeWrap.lastChild.textContent = ` Also move all ${taskCount} task(s) in this project to Trash`;
      }
      cascadeWrap.style.display = taskCount > 0 ? "flex" : "none";
    } else {
      const downstream = (app.stateCache.allTasks || []).filter(
        (t) => (t.status === "todo" || t.status === "in_progress") && (t.blockers || []).some((b) => b.dep_type === "task" && b.target_task_id === target.id)
      );
      if (downstream.length > 0) {
        const names = downstream.slice(0, 3).map((t) => `"${t.title}"`).join(", ") + (downstream.length > 3 ? ` (+${downstream.length - 3} more)` : "");
        byId("confirm-message").textContent = `Move "${title}" to Trash? ${downstream.length} open task(s) depend on it (${names}) and will automatically unblock unless you also move them to Trash.`;
        if (cascadeWrap.lastChild) {
          cascadeWrap.lastChild.textContent = ` Also move those ${downstream.length} dependent task(s) to Trash`;
        }
        cascadeWrap.style.display = "flex";
      } else {
        byId("confirm-message").textContent = `Move "${title}" to Trash? You can restore it anytime from Preferences \u2192 Trash.`;
        cascadeWrap.style.display = "none";
      }
    }
    const btn = document.querySelector("#confirm-modal .danger-solid-btn");
    if (btn) {
      btn.textContent = "Move to Trash";
      btn.style.background = "var(--danger)";
    }
    byId("confirm-modal").classList.add("open");
  }
  function openClearBlockerConfirm(depId, depType, description) {
    detailState.pendingConfirmAction = { type: "clear_blocker", depId };
    const confirmTitle = byId("confirm-title");
    confirmTitle.textContent = "Clear Blocker?";
    confirmTitle.style.color = "var(--danger)";
    byId("confirm-message").textContent = `Are you sure you want to manually clear [${depType}] "${description}"?`;
    byId("confirm-cascade-wrap").style.display = "none";
    const btn = document.querySelector("#confirm-modal .danger-solid-btn");
    if (btn) {
      btn.textContent = "Yes, Clear";
      btn.style.background = "var(--danger)";
    }
    byId("confirm-modal").classList.add("open");
  }
  function openExplodeChecklistConfirm(skipDirtyCheck = false) {
    if (!detailState.target || detailState.target.mode !== "edit" || detailState.target.kind !== "task" || !detailState.target.id) {
      return;
    }
    if (detailState.target.isQueuedCreate) {
      toast("Save this task online first before turning it into a project");
      return;
    }
    if (app.isOffline) {
      toast("Turning a checklist into a project requires a connection");
      return;
    }
    if (!skipDirtyCheck && isDetailDirty()) {
      openDirtyExternalActionConfirm("explode_checklist");
      return;
    }
    const unchecked = detailState.checklist.filter((i) => !i.done && i.text.trim());
    const skipped = detailState.checklist.filter((i) => i.done).length;
    if (!unchecked.length) {
      toast("Add at least one unchecked item first");
      return;
    }
    const title = textareaEl("d-title").value.trim() || detailState.target.id;
    const ordered = detailState.checklistOrdered;
    const skipNote = skipped ? ` ${skipped} checked item${skipped === 1 ? "" : "s"} will be skipped.` : "";
    const msg = ordered ? `Promote "${title}" to a new Project with ${unchecked.length} sequential step${unchecked.length === 1 ? "" : "s"} linked as blockers? Only step 1 starts in Next.${skipNote} The original task moves to Trash.` : `Promote "${title}" to a new Project with ${unchecked.length} parallel task${unchecked.length === 1 ? "" : "s"}?${skipNote} The original task moves to Trash.`;
    detailState.pendingConfirmAction = { type: "explode_checklist", id: detailState.target.id, title };
    const confirmTitle = byId("confirm-title");
    confirmTitle.textContent = "Turn into Project?";
    confirmTitle.style.color = "var(--text)";
    byId("confirm-message").textContent = msg;
    byId("confirm-cascade-wrap").style.display = "none";
    const btn = document.querySelector("#confirm-modal .danger-solid-btn");
    if (btn) {
      btn.textContent = "Create Project";
      btn.style.background = "var(--accent)";
    }
    byId("confirm-modal").classList.add("open");
  }
  function openProjectEmptyPrompt(proj, doneCount) {
    detailState.pendingConfirmAction = {
      type: "project_now_empty",
      projectId: proj.id,
      title: proj.title
    };
    const confirmTitle = byId("confirm-title");
    confirmTitle.textContent = doneCount > 0 ? "Project complete?" : "Empty project";
    confirmTitle.style.color = "var(--text)";
    byId("confirm-message").textContent = doneCount > 0 ? `"${proj.title}" has no more open tasks (${doneCount} done). Move it to Trash or mark it Completed?` : `"${proj.title}" has no tasks left. Move it to Trash or mark it Completed?`;
    byId("confirm-cascade-wrap").style.display = "none";
    const cancelBtn = maybeButtonEl("confirm-cancel-btn");
    if (cancelBtn) cancelBtn.textContent = "Keep Active";
    const secBtn = maybeButtonEl("confirm-secondary-btn");
    if (secBtn) {
      secBtn.textContent = "Mark Completed";
      secBtn.style.display = "inline-flex";
    }
    const btn = maybeButtonEl("confirm-primary-btn");
    if (btn) {
      btn.textContent = "Move to Trash";
      btn.style.background = "var(--danger)";
    }
    byId("confirm-modal").classList.add("open");
  }
  function openCleanupEmptyProjectsConfirm(idsCsv) {
    const idSet = new Set(
      String(idsCsv || "").split(",").map((s) => s.trim()).filter(Boolean)
    );
    const targets = (app.stateCache.projects || []).filter(
      (p) => idSet.has(p.id) && p.status === "active" && !p._queued
    );
    if (!targets.length) return;
    if (targets.length === 1) {
      const p = targets[0];
      const doneCount = (app.stateCache.allTasks || []).filter(
        (t) => t.project_id === p.id && t.status === "done"
      ).length;
      openProjectEmptyPrompt(p, doneCount);
      return;
    }
    const shown = targets.slice(0, 4).map((p) => `"${p.title}"`);
    const more = targets.length > 4 ? ` (+${targets.length - 4} more)` : "";
    detailState.pendingConfirmAction = {
      type: "cleanup_empty_projects",
      projectIds: targets.map((p) => p.id)
    };
    const confirmTitle = byId("confirm-title");
    confirmTitle.textContent = "Clean up empty projects?";
    confirmTitle.style.color = "var(--text)";
    byId("confirm-message").textContent = `${targets.length} active projects have no open tasks: ${shown.join(", ")}${more}. Move them all to Trash or mark them Completed?`;
    byId("confirm-cascade-wrap").style.display = "none";
    const cancelBtn = maybeButtonEl("confirm-cancel-btn");
    if (cancelBtn) cancelBtn.textContent = "Cancel";
    const secBtn = maybeButtonEl("confirm-secondary-btn");
    if (secBtn) {
      secBtn.textContent = "Mark All Completed";
      secBtn.style.display = "inline-flex";
    }
    const btn = maybeButtonEl("confirm-primary-btn");
    if (btn) {
      btn.textContent = "Move All to Trash";
      btn.style.background = "var(--danger)";
    }
    byId("confirm-modal").classList.add("open");
  }
  async function trashProjectsByIds(ids) {
    let done = 0;
    let queued = 0;
    const q = new URLSearchParams({ delete_tasks: "false", actor: app.activeUser });
    for (const id of ids) {
      try {
        await api(`/api/projects/${encodeURIComponent(id)}?${q.toString()}`, { method: "DELETE" });
        done += 1;
      } catch (rawErr) {
        const err = rawErr;
        if (isConnectivityError(err)) {
          setOffline(true);
          enqueueAction({ kind: "delete_project", projectId: id, deleteTasks: false, actor: app.activeUser });
          queued += 1;
        } else {
          toast(`Error: ${err.message}`);
        }
      }
    }
    if (queued) {
      toast(
        queued === 1 ? "Saved offline \u2014 will move project to Trash when reconnected" : `Saved offline \u2014 will move ${queued} projects to Trash when reconnected`
      );
      render();
    } else if (done) {
      toast(done === 1 ? "Project moved to Trash" : `${done} projects moved to Trash`);
      refresh();
    }
  }
  async function completeProjectsByIds(ids) {
    let done = 0;
    let queued = 0;
    for (const id of ids) {
      const payload = { status: "completed", actor: app.activeUser };
      try {
        await api(`/api/projects/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify(payload)
        });
        done += 1;
      } catch (rawErr) {
        const err = rawErr;
        if (isConnectivityError(err)) {
          setOffline(true);
          enqueueAction({ kind: "update_project", projectId: id, payload });
          queued += 1;
        } else {
          toast(`Error: ${err.message}`);
        }
      }
    }
    if (queued) {
      toast(
        queued === 1 ? "Saved offline \u2014 will complete project when reconnected" : `Saved offline \u2014 will complete ${queued} projects when reconnected`
      );
      render();
    } else if (done) {
      toast(done === 1 ? "Project marked Completed" : `${done} projects marked Completed`);
      refresh();
    }
  }
  function closeDeleteConfirm(cancelled = true) {
    const action = detailState.pendingConfirmAction;
    if (cancelled && action && action.type === "complete_project" && action.selectEl && action.prevStatus) {
      action.selectEl.value = action.prevStatus;
    }
    const cancelBtn = maybeButtonEl("confirm-cancel-btn");
    if (cancelBtn) cancelBtn.textContent = "Cancel";
    const secBtn = maybeButtonEl("confirm-secondary-btn");
    if (secBtn) {
      secBtn.textContent = "Discard & Continue";
      secBtn.style.display = "none";
    }
    byId("confirm-modal").classList.remove("open");
    detailState.pendingConfirmAction = null;
  }
  function confirmSecondary() {
    const action = detailState.pendingConfirmAction;
    closeDeleteConfirm(false);
    if (!action) return;
    if (action.type === "project_now_empty" && action.projectId) {
      void updateProjectField(action.projectId, { status: "completed" });
      return;
    }
    if (action.type === "cleanup_empty_projects" && action.projectIds && action.projectIds.length) {
      void completeProjectsByIds(action.projectIds);
      return;
    }
    if (action.type !== "dirty_external_action") return;
    if (action.externalAction === "ask_agent") {
      launchAskOpenClawForEmailBlocker();
    } else if (action.externalAction === "explode_checklist") {
      openExplodeChecklistConfirm(true);
    }
  }
  async function confirmDelete() {
    const action = detailState.pendingConfirmAction;
    const checked = inputEl("confirm-cascade").checked;
    closeDeleteConfirm(false);
    if (!action) return;
    if (action.type === "discard_detail") {
      closeDetailModal(true);
      if (action.projectId) openDetailModal("project", action.projectId);
      return;
    }
    if (action.type === "dirty_external_action") {
      const ok = await submitDetailForm(void 0, true);
      if (!ok) return;
      if (action.externalAction === "ask_agent") {
        launchAskOpenClawForEmailBlocker();
      } else if (action.externalAction === "explode_checklist") {
        openExplodeChecklistConfirm(true);
      }
      return;
    }
    if (action.type === "complete_project" && action.projectId) {
      await updateProjectField(action.projectId, {
        status: "completed",
        complete_open_tasks: checked
      });
      return;
    }
    if (action.type === "project_now_empty" && action.projectId) {
      await trashProjectsByIds([action.projectId]);
      return;
    }
    if (action.type === "cleanup_empty_projects" && action.projectIds && action.projectIds.length) {
      await trashProjectsByIds(action.projectIds);
      return;
    }
    if (action.type === "complete_project_detail" && action.projectId && action.payload) {
      await saveProjectPatch(action.projectId, {
        ...action.payload,
        complete_open_tasks: checked
      });
      return;
    }
    if (action.type === "explode_checklist" && action.id) {
      const taskId = action.id;
      try {
        await flushPendingChecklistOps();
        const res = await api(
          `/api/tasks/${encodeURIComponent(taskId)}/explode-checklist`,
          {
            method: "POST",
            body: JSON.stringify({ actor: app.activeUser })
          }
        );
        const count = (res.tasks || []).length;
        const projTitle = res.project?.title || action.title || "New Project";
        toast(`Created project "${projTitle}" (${count} ${res.ordered ? "linked steps" : "tasks"})`);
        closeDetailModal(true);
        await refresh();
        if (res.project?.id) {
          openProjectTasks(res.project.id);
        }
      } catch (rawErr) {
        const err = rawErr;
        if (isConnectivityError(err)) {
          setOffline(true);
          toast("Turning a checklist into a project requires a connection");
        } else {
          toast(`Error: ${err.message}`);
        }
      }
      return;
    }
    if (action.type === "clear_blocker" && action.depId) {
      await clearBlocker(action.depId);
      detailState.blockers = detailState.blockers.filter((b) => b.id !== action.depId);
      renderDetailBlockersRows();
      return;
    }
    if (!detailState.target || !detailState.target.id) return;
    const { kind, id, isQueuedCreate } = detailState.target;
    const deleteTasks = checked;
    if (isQueuedCreate) {
      app.outbox = app.outbox.filter((o) => o.id !== id);
      saveOutbox();
      toast(kind === "project" ? "Removed queued project" : "Removed queued task");
      closeDetailModal(true);
      render();
      return;
    }
    if (kind === "project") {
      const q = new URLSearchParams({
        delete_tasks: deleteTasks ? "true" : "false",
        actor: app.activeUser
      });
      try {
        await api(`/api/projects/${encodeURIComponent(id)}?${q.toString()}`, { method: "DELETE" });
        toast("Project moved to Trash");
        closeDetailModal(true);
        refresh();
      } catch (rawErr) {
        const err = rawErr;
        if (isConnectivityError(err)) {
          setOffline(true);
          enqueueAction({ kind: "delete_project", projectId: id, deleteTasks, actor: app.activeUser });
          toast("Saved offline \u2014 will delete project when reconnected");
          closeDetailModal(true);
          render();
        } else {
          toast(`Error: ${err.message}`);
        }
      }
    } else {
      const q = new URLSearchParams({
        delete_downstream: deleteTasks ? "true" : "false",
        actor: app.activeUser
      });
      try {
        const res = await api(
          `/api/tasks/${encodeURIComponent(id)}?${q.toString()}`,
          {
            method: "DELETE"
          }
        );
        const extra = res && Array.isArray(res.downstream_deleted_ids) && res.downstream_deleted_ids.length ? ` (+${res.downstream_deleted_ids.length} dependent)` : "";
        toast(`Task moved to Trash${extra}`);
        closeDetailModal(true);
        refresh();
      } catch (rawErr) {
        const err = rawErr;
        if (isConnectivityError(err)) {
          setOffline(true);
          enqueueAction({ kind: "delete_task", taskId: id, deleteDownstream: deleteTasks, actor: app.activeUser });
          toast("Saved offline \u2014 will delete task when reconnected");
          closeDetailModal(true);
          render();
        } else {
          toast(`Error: ${err.message}`);
        }
      }
    }
  }
  async function saveProjectPatch(id, payload) {
    const reqPayload = detailState.target && detailState.target.loadedUpdatedAt && !("expected_updated_at" in payload) ? { ...payload, expected_updated_at: detailState.target.loadedUpdatedAt } : payload;
    try {
      await api(`/api/projects/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(reqPayload)
      });
      toast("Project saved");
      closeDetailModal(true);
      refresh();
    } catch (rawErr) {
      const err = rawErr;
      if (err && err.status === 409) {
        const overwrite = confirm(
          "This project was updated elsewhere since you opened it.\n\nPress OK to overwrite with your changes, or Cancel to reload the latest version."
        );
        if (overwrite) {
          const { expected_updated_at: _ignored, ...forcePayload } = reqPayload;
          try {
            await api(`/api/projects/${encodeURIComponent(id)}`, {
              method: "PATCH",
              body: JSON.stringify(forcePayload)
            });
            toast("Project saved (overwrote newer changes)");
            closeDetailModal(true);
            refresh();
          } catch (rawRetryErr) {
            const retryErr = rawRetryErr;
            if (isConnectivityError(retryErr)) {
              setOffline(true);
              enqueueAction({ kind: "update_project", projectId: id, payload: forcePayload });
              toast("Saved offline \u2014 will sync when reconnected");
              closeDetailModal(true);
              render();
            } else {
              toast(`Error: ${retryErr?.message || "Failed to save project"}`);
            }
          }
        } else {
          await refresh();
          openDetailModal("project", id);
          toast("Reloaded latest project");
        }
        return;
      }
      if (isConnectivityError(err)) {
        setOffline(true);
        const { expected_updated_at: _ignored, ...offlinePayload } = reqPayload;
        enqueueAction({ kind: "update_project", projectId: id, payload: offlinePayload });
        toast("Saved offline \u2014 will sync when reconnected");
        closeDetailModal(true);
        render();
      } else {
        toast(`Error: ${err.message}`);
      }
    }
  }
  var isSubmittingDetail = false;
  async function submitDetailForm(e, keepOpenOnSuccess = false) {
    if (e) e.preventDefault();
    if (isSubmittingDetail || !detailState.target) return false;
    const { mode, kind, id } = detailState.target;
    const title = textareaEl("d-title").value.trim();
    if (!title) {
      toast("Title is required");
      textareaEl("d-title").focus();
      return false;
    }
    const description = "";
    const notes = textareaEl("d-notes").value;
    const saveBtn = maybeButtonEl("d-save-btn");
    isSubmittingDetail = true;
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving\u2026";
    }
    try {
      if (kind === "project") {
        const scope = selectEl("dp-scope").value;
        const priority = selectEl("dp-priority").value;
        const dpPlaceEl = document.getElementById("dp-place");
        if (mode === "create") {
          const status2 = selectEl("d-kind").value === "list" ? "list" : "active";
          const payload3 = buildProjectCreatePayload({
            title,
            description,
            scope,
            priority,
            status: status2,
            place: dpPlaceEl ? dpPlaceEl.value || null : void 0,
            notes,
            actor: app.activeUser
          });
          if (app.isOffline) {
            enqueueAction({ kind: "create_project", payload: payload3 });
            toast("Project queued offline \u2014 will sync when reconnected");
            closeDetailModal(true);
            render();
            return true;
          }
          try {
            await api("/api/projects", { method: "POST", body: JSON.stringify(payload3) });
            toast(status2 === "list" ? "List added" : "Project added");
            closeDetailModal(true);
            refresh();
          } catch (rawErr) {
            const err = rawErr;
            if (isConnectivityError(err)) {
              setOffline(true);
              enqueueAction({ kind: "create_project", payload: payload3 });
              toast("Project queued offline \u2014 will sync when reconnected");
              closeDetailModal(true);
              render();
            } else {
              toast(`Error: ${err.message}`);
              return false;
            }
          }
          return true;
        }
        if (!id) return false;
        if (detailState.target.isQueuedCreate) {
          const entry = app.outbox.find((o) => o.id === id && o.kind === "create_project");
          if (entry) {
            entry.payload = { ...entry.payload, title, description, scope, priority, metadata: { notes } };
            saveOutbox();
          }
          toast("Updated queued project");
          closeDetailModal(true);
          render();
          return true;
        }
        const status = selectEl("dp-type").value === "list" ? "list" : selectEl("dp-status").value || "active";
        const payload2 = buildProjectUpdatePayload({
          title,
          description,
          scope,
          priority,
          status,
          hasPlaceField: !!dpPlaceEl,
          place: dpPlaceEl ? dpPlaceEl.value || null : null,
          notes,
          actor: app.activeUser
        });
        const prevProj = (app.stateCache.projects || []).find((p) => p.id === id);
        if (status === "completed" && (!prevProj || prevProj.status !== "completed")) {
          const openCount = (app.stateCache.allTasks || []).filter(
            (t) => t.project_id === id && (t.status === "todo" || t.status === "in_progress" || t.status === "on_hold")
          ).length;
          if (openCount > 0) {
            detailState.pendingConfirmAction = { type: "complete_project_detail", projectId: id, payload: payload2 };
            const confirmTitle = byId("confirm-title");
            confirmTitle.textContent = "Complete Project?";
            confirmTitle.style.color = "var(--text)";
            byId("confirm-message").textContent = `"${title || id}" still has ${openCount} open task(s).`;
            const cascadeWrap = byId("confirm-cascade-wrap");
            const cascadeBox = inputEl("confirm-cascade");
            cascadeBox.checked = false;
            if (cascadeWrap.lastChild) {
              cascadeWrap.lastChild.textContent = ` Also mark its ${openCount} open task(s) Done`;
            }
            cascadeWrap.style.display = "flex";
            const btn = document.querySelector("#confirm-modal .danger-solid-btn");
            if (btn) {
              btn.textContent = "Complete Project";
              btn.style.background = "var(--accent)";
            }
            byId("confirm-modal").classList.add("open");
            return false;
          }
        }
        if (app.isOffline) {
          enqueueAction({ kind: "update_project", projectId: id, payload: payload2 });
          toast("Saved offline \u2014 will sync when reconnected");
          closeDetailModal(true);
          render();
          return true;
        }
        await saveProjectPatch(id, payload2);
        return true;
      }
      commitPendingTagInput();
      const dueVal = inputEl("d-due").value || null;
      const deferVal = inputEl("d-defer").value || null;
      const rawRemindInput = inputEl("d-remind").value.trim();
      const remVal = localInputValueToIso(rawRemindInput);
      if (rawRemindInput && rawRemindInput !== detailInitialRemindValue) {
        const hasSub = await hasLocalPushSubscription();
        if (!hasSub) {
          const proceed = confirm(
            "Push alerts aren't enabled on this device, so you may not receive this reminder here.\n\nSave anyway?"
          );
          if (!proceed) return false;
        }
      }
      const projVal = selectEl("d-project").value || null;
      const recVal = readRepeatFromForm("d");
      const draftBlocker = buildPendingBlockerPayload();
      const stagedBlockers = detailState.pendingBlockers.map((p) => p.payload);
      if (draftBlocker) stagedBlockers.push(draftBlocker);
      const dPlaceEl = document.getElementById("d-place");
      const dStatusEl = document.getElementById("d-status");
      const chosenStatus = dStatusEl ? dStatusEl.value : "todo";
      if (mode === "create") {
        const clientRequestId = `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        const payload2 = buildTaskCreatePayload({
          title,
          description,
          projectId: projVal,
          scope: selectEl("d-scope").value,
          priority: selectEl("d-priority").value,
          status: chosenStatus === "on_hold" ? "on_hold" : null,
          includePlace: !!dPlaceEl,
          place: dPlaceEl ? dPlaceEl.value || "inherit" : null,
          dueAt: dueVal,
          deferUntil: deferVal,
          recurrence: recVal,
          remindAt: remVal,
          tags: detailState.tags.slice(),
          clientRequestId,
          notes,
          checklist: detailState.checklist,
          checklistOrdered: detailState.checklistOrdered,
          actor: app.activeUser
        });
        if (app.isOffline) {
          enqueueAction({
            kind: "create_task",
            payload: payload2,
            pendingBlockers: stagedBlockers.map((bp) => ({ payload: bp, label: blockerPreviewLabel(bp) }))
          });
          toast("Task queued offline \u2014 will sync when reconnected");
          closeDetailModal(true);
          render();
          return true;
        }
        try {
          if (stagedBlockers.length) {
            await api("/api/tasks/graph", {
              method: "POST",
              body: JSON.stringify(
                buildTaskGraphCreatePayload(
                  {
                    title,
                    description,
                    projectId: projVal,
                    scope: selectEl("d-scope").value,
                    priority: selectEl("d-priority").value,
                    status: chosenStatus === "on_hold" ? "on_hold" : null,
                    includePlace: !!dPlaceEl,
                    place: dPlaceEl ? dPlaceEl.value || "inherit" : null,
                    dueAt: dueVal,
                    deferUntil: deferVal,
                    recurrence: recVal,
                    remindAt: remVal,
                    tags: detailState.tags.slice(),
                    clientRequestId,
                    notes,
                    checklist: detailState.checklist,
                    checklistOrdered: detailState.checklistOrdered,
                    actor: app.activeUser
                  },
                  stagedBlockers
                )
              )
            });
          } else {
            await api("/api/tasks", {
              method: "POST",
              body: JSON.stringify(payload2)
            });
          }
          toast(stagedBlockers.length ? "Task & blocker(s) added" : "Task added");
          closeDetailModal(true);
          refresh();
          return true;
        } catch (rawErr) {
          const err = rawErr;
          if (isConnectivityError(err)) {
            setOffline(true);
            enqueueAction({
              kind: "create_task",
              payload: payload2,
              pendingBlockers: stagedBlockers.map((bp) => ({ payload: bp, label: blockerPreviewLabel(bp) }))
            });
            toast("Task queued offline \u2014 will sync when reconnected");
            closeDetailModal(true);
            render();
            return true;
          } else {
            toast(`Error: ${err.message}`);
            return false;
          }
        }
      }
      if (!id) return false;
      if (detailState.target.isQueuedCreate) {
        const entry = app.outbox.find((o) => o.id === id && o.kind === "create_task");
        if (entry) {
          entry.payload = {
            ...entry.payload,
            title,
            description,
            project_id: projVal,
            scope: selectEl("d-scope").value,
            priority: selectEl("d-priority").value,
            ...chosenStatus === "on_hold" ? { status: "on_hold" } : { status: "todo" },
            due_at: dueVal,
            defer_until: deferVal,
            recurrence: recVal,
            remind_at: remVal,
            tags: detailState.tags.slice(),
            metadata: {
              ...entry.payload?.metadata || {},
              notes,
              checklist: detailState.checklist,
              checklist_ordered: detailState.checklistOrdered
            }
          };
          entry.pendingBlockers = stagedBlockers.map(
            (bp, i) => detailState.pendingBlockers[i] ? detailState.pendingBlockers[i] : { payload: bp, label: blockerPreviewLabel(bp) }
          );
          saveOutbox();
        }
        toast("Updated queued task");
        closeDetailModal(true);
        render();
        return true;
      }
      const prevTask = (app.stateCache.allTasks || []).find((t) => t.id === id) || null;
      const nextStatus = chosenStatus === "on_hold" ? "on_hold" : prevTask && prevTask.status === "on_hold" ? "todo" : null;
      const payload = buildTaskUpdatePayload({
        title,
        description,
        projectId: projVal,
        scope: selectEl("d-scope").value,
        priority: selectEl("d-priority").value,
        status: nextStatus,
        hasPlaceField: !!dPlaceEl,
        place: dPlaceEl ? dPlaceEl.value || "inherit" : null,
        dueAt: dueVal,
        deferUntil: deferVal,
        recurrence: recVal,
        remindAt: remVal,
        tags: detailState.tags.slice(),
        notes,
        actor: app.activeUser
      });
      await flushPendingChecklistOps();
      if (app.isOffline) {
        enqueueAction({ kind: "update_task", taskId: id, payload });
        if (draftBlocker) {
          enqueueAction({
            kind: "add_dependency",
            taskId: id,
            payload: draftBlocker
          });
        }
        toast("Saved offline \u2014 will sync when reconnected");
        closeDetailModal(true);
        render();
        return true;
      }
      const onlinePayload = detailState.target.loadedUpdatedAt ? { ...payload, expected_updated_at: detailState.target.loadedUpdatedAt } : payload;
      try {
        const updatedTask = await api(`/api/tasks/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify(onlinePayload)
        });
        if (updatedTask && updatedTask.updated_at) {
          syncLocalTaskUpdatedAt(id, updatedTask.updated_at);
        }
        if (draftBlocker) {
          await api(`/api/tasks/${encodeURIComponent(id)}/dependencies`, {
            method: "POST",
            body: JSON.stringify(draftBlocker)
          });
        }
        toast(draftBlocker ? "Task & blocker saved" : "Task saved");
        if (keepOpenOnSuccess) {
          initialDraftSig = computeDetailDraftSig();
        } else {
          closeDetailModal(true);
        }
        refresh();
        return true;
      } catch (rawErr) {
        const err = rawErr;
        if (err && err.status === 409) {
          const overwrite = confirm(
            "This task was updated elsewhere since you opened it.\n\nPress OK to overwrite with your changes, or Cancel to reload the latest version."
          );
          if (overwrite) {
            try {
              await api(`/api/tasks/${encodeURIComponent(id)}`, {
                method: "PATCH",
                body: JSON.stringify(payload)
              });
              if (draftBlocker) {
                await api(`/api/tasks/${encodeURIComponent(id)}/dependencies`, {
                  method: "POST",
                  body: JSON.stringify(draftBlocker)
                });
              }
              toast("Task saved (overwrote newer changes)");
              closeDetailModal(true);
              refresh();
            } catch (rawRetryErr) {
              const retryErr = rawRetryErr;
              if (isConnectivityError(retryErr)) {
                setOffline(true);
                enqueueAction({ kind: "update_task", taskId: id, payload });
                if (draftBlocker) {
                  enqueueAction({
                    kind: "add_dependency",
                    taskId: id,
                    payload: draftBlocker
                  });
                }
                toast("Saved offline \u2014 will sync when reconnected");
                closeDetailModal(true);
              } else {
                toast(`Error: ${retryErr?.message || "Failed to save task"}`);
              }
            }
          } else {
            await refresh();
            openDetailModal("task", id);
            toast("Reloaded latest task");
          }
        } else if (isConnectivityError(err)) {
          setOffline(true);
          enqueueAction({ kind: "update_task", taskId: id, payload });
          if (draftBlocker) {
            enqueueAction({
              kind: "add_dependency",
              taskId: id,
              payload: draftBlocker
            });
          }
          toast("Saved offline \u2014 will sync when reconnected");
          closeDetailModal(true);
          render();
        } else {
          toast(`Error: ${err.message}`);
        }
      }
    } finally {
      isSubmittingDetail = false;
      if (saveBtn) {
        saveBtn.disabled = false;
        syncDetailSaveButtonLabel();
      }
    }
    return true;
  }

  // src/household/static/ui/ts/agent-live.ts
  async function sendAgentMessage(e, inputId = "chat-input") {
    e.preventDefault();
    const input = byId(inputId);
    const chatBtn = buttonEl("chat-send");
    const message = input.value.trim();
    if (!message) return;
    const payload = { message, sender: app.activeUser };
    input.value = "";
    autoGrow(input);
    appendChatMessage(app.activeUser, "user", message);
    openChatSheet();
    if (app.isOffline || app.agentStatus === "error") {
      enqueueAgentMessage(payload);
      appendChatMessage(
        app.activeUser,
        "queued",
        app.isOffline ? "Saved offline \u2014 Agent will reply automatically once reconnected." : `Agent unavailable (${shortAgentError(app.agentLastError)}) \u2014 message queued. Tap Retry when ready.`
      );
      toast("Question queued for Agent");
      return;
    }
    const sender = app.activeUser;
    const thinkingId = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const replaceThinking = (role, text) => {
      const history = app.chatHistory[sender];
      if (!Array.isArray(history)) return;
      const idx = history.findIndex((m) => m && m.id === thinkingId);
      if (idx === -1) return;
      history[idx] = { role, text, ts: (/* @__PURE__ */ new Date()).toISOString() };
      saveChatHistory();
      renderChatMessages();
    };
    chatBtn.disabled = true;
    chatBtn.textContent = "...";
    appendChatMessage(sender, "agent", "Thinking...", thinkingId);
    try {
      const res = await api(
        "/api/agent",
        { method: "POST", body: JSON.stringify(payload) },
        12e4
      );
      app.agentStatus = "ok";
      app.agentLastError = "";
      replaceThinking("agent", res.reply);
      refresh();
    } catch (rawErr) {
      const err = rawErr;
      if (err && err.isNetworkError) {
        setOffline(true);
        enqueueAgentMessage(payload);
        replaceThinking(
          "queued",
          "Connection lost \u2014 saved offline and will send automatically when reconnected."
        );
      } else {
        app.agentStatus = "error";
        app.agentLastError = err.message || "Agent unavailable";
        enqueueAgentMessage(payload);
        replaceThinking(
          "queued",
          `Agent unavailable (${shortAgentError(app.agentLastError)}) \u2014 message queued. Tap Retry when ready.`
        );
      }
    } finally {
      chatBtn.disabled = false;
      updateConnectionUI();
    }
  }
  function initPullToRefresh() {
    const scroller = byId("scroll-area");
    const ptr = byId("ptr-indicator");
    let startY = 0;
    let pulling = false;
    let dist = 0;
    const THRESHOLD = 68;
    scroller.addEventListener(
      "touchstart",
      (e) => {
        if (scroller.scrollTop <= 0 && e.touches.length === 1) {
          startY = e.touches[0].clientY;
          pulling = true;
          dist = 0;
        }
      },
      { passive: true }
    );
    scroller.addEventListener(
      "touchmove",
      (e) => {
        if (!pulling) return;
        const dy = e.touches[0].clientY - startY;
        if (dy > 6 && scroller.scrollTop <= 0) {
          dist = Math.min(dy * 0.55, 96);
          ptr.style.transition = "none";
          ptr.style.height = `${dist}px`;
          ptr.textContent = dist >= THRESHOLD ? "Release to refresh" : "Pull down to refresh";
        } else {
          pulling = false;
          ptr.style.height = "0px";
        }
      },
      { passive: true }
    );
    scroller.addEventListener("touchend", async () => {
      if (!pulling) return;
      pulling = false;
      ptr.style.transition = "height 0.18s ease";
      if (dist >= THRESHOLD) {
        ptr.style.height = "40px";
        ptr.textContent = "Refreshing...";
        await syncAndRefresh(false);
        setTimeout(() => {
          ptr.style.height = "0px";
        }, 220);
      } else {
        ptr.style.height = "0px";
      }
      dist = 0;
    });
  }
  var eventSource = null;
  var isProbing = false;
  async function probeConnection() {
    if (isProbing || document.visibilityState === "hidden") return;
    isProbing = true;
    try {
      await api("/api/health", {}, 1500);
      if (app.isOffline) {
        setOffline(false);
        await syncAndRefresh(false);
        connectLiveUpdates();
      }
    } catch (err) {
      if (isConnectivityError(err)) {
        setOffline(true);
      }
    } finally {
      isProbing = false;
    }
  }
  var sseReconnectTimer = null;
  var sseReconnectDelayMs = 2e3;
  function connectLiveUpdates() {
    if (eventSource || !("EventSource" in window)) return;
    if (document.visibilityState === "hidden") return;
    if (sseReconnectTimer !== null) {
      clearTimeout(sseReconnectTimer);
      sseReconnectTimer = null;
    }
    eventSource = new EventSource("/api/events");
    eventSource.addEventListener("connected", () => {
      sseReconnectDelayMs = 2e3;
      if (app.isOffline) {
        setOffline(false);
        syncAndRefresh(false);
      }
    });
    eventSource.addEventListener("update", () => {
      if (!app.isSyncing) refresh();
    });
    eventSource.onerror = () => {
      if (eventSource && eventSource.readyState === EventSource.CLOSED) {
        eventSource = null;
        if (document.visibilityState === "visible" && sseReconnectTimer === null) {
          const delay = sseReconnectDelayMs;
          sseReconnectDelayMs = Math.min(sseReconnectDelayMs * 2, 3e4);
          sseReconnectTimer = window.setTimeout(() => {
            sseReconnectTimer = null;
            connectLiveUpdates();
          }, delay);
        }
      }
      if (document.visibilityState === "visible") {
        probeConnection();
      }
    };
  }
  function disconnectLiveUpdates() {
    if (sseReconnectTimer !== null) {
      clearTimeout(sseReconnectTimer);
      sseReconnectTimer = null;
    }
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
  }
  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - base64String.length % 4) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(base64);
    const out = new Uint8Array(new ArrayBuffer(raw.length));
    for (let i = 0; i < raw.length; i++) {
      out[i] = raw.charCodeAt(i);
    }
    return out;
  }
  async function hasLocalPushSubscription() {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      return false;
    }
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (!sub) return false;
      if ("Notification" in window && Notification.permission !== "granted") return false;
      return true;
    } catch {
      return false;
    }
  }
  async function updateAlertButtonState() {
    const btn = maybeById("alerts-btn");
    const disableBtn = maybeById("alerts-disable-btn");
    if (!btn) return;
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      btn.textContent = "Alerts (Home Screen App)";
      if (disableBtn) disableBtn.style.display = "none";
      return;
    }
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) {
      btn.textContent = "Alerts On \xB7 Test";
      btn.classList.add("enabled");
      if (disableBtn) disableBtn.style.display = "inline-block";
    } else {
      btn.textContent = "Enable Alerts";
      btn.classList.remove("enabled");
      if (disableBtn) disableBtn.style.display = "none";
    }
  }
  async function disableAlerts() {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        try {
          await api("/api/push/unsubscribe", {
            method: "POST",
            body: JSON.stringify({ endpoint: sub.endpoint })
          });
        } catch {
        }
        await sub.unsubscribe();
      }
      await updateAlertButtonState();
      toast("Push alerts disabled on this device");
    } catch (rawErr) {
      const err = rawErr;
      toast(`Could not disable alerts: ${err.message}`);
    }
  }
  async function handleAlertsClick() {
    if (app.isOffline) {
      toast("Cannot configure alerts while offline");
      return;
    }
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      toast("Install to your Home Screen first (Safari: Share \u2192 Add to Home Screen; Chrome: \u22EE \u2192 Install app)");
      return;
    }
    try {
      const reg = await navigator.serviceWorker.register("/sw.js");
      let sub = await reg.pushManager.getSubscription();
      if (sub) {
        await api("/api/push/subscribe", {
          method: "POST",
          body: JSON.stringify({ scope: app.activeUser, subscription: sub.toJSON() })
        });
        const res = await api("/api/push/test", {
          method: "POST",
          body: JSON.stringify({ scope: app.activeUser })
        });
        if (res.sent > 0) {
          toast(`Sent test alert to ${app.activeUser} (${res.sent} device)`);
        } else if (res.errors && res.errors.length) {
          toast(`Alert failed: ${res.errors[0]}`);
        } else {
          toast(`No subscribed devices for ${app.activeUser}`);
        }
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        toast("Notifications permission denied");
        return;
      }
      const { publicKey } = await api("/api/push/vapid-public-key");
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey)
      });
      await api("/api/push/subscribe", {
        method: "POST",
        body: JSON.stringify({ scope: app.activeUser, subscription: sub.toJSON() })
      });
      await updateAlertButtonState();
      toast(`Push alerts enabled for ${app.activeUser}!`);
    } catch (rawErr) {
      const err = rawErr;
      toast(`Alerts error: ${err.message}`);
    }
  }
  function isTextInputElement(el) {
    if (!el) return false;
    if (el.tagName === "TEXTAREA") return true;
    if (el.tagName === "INPUT") {
      const t = el.type;
      return !["checkbox", "radio", "button", "submit"].includes(t);
    }
    return false;
  }
  function scrollFocusedInputIntoView() {
    const active = document.activeElement;
    if (!active || active.id === "chat-input") return;
    if (!isTextInputElement(active)) return;
    try {
      active.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    } catch {
      try {
        active.scrollIntoView(false);
      } catch {
      }
    }
  }
  function syncVisualViewport(scrollActive = false) {
    const vv = window.visualViewport;
    const active = document.activeElement;
    const inputFocused = isTextInputElement(active);
    if (vv) {
      const kbOpen = inputFocused || window.innerHeight - vv.height > 120;
      document.body.classList.toggle("keyboard-open", kbOpen);
      if (kbOpen) {
        document.documentElement.style.setProperty("--vvh", `${vv.height}px`);
        document.documentElement.style.setProperty("--vvt", `${vv.offsetTop}px`);
      } else {
        document.documentElement.style.setProperty("--vvh", "100dvh");
        document.documentElement.style.setProperty("--vvt", "0px");
        if (window.scrollY !== 0) window.scrollTo(0, 0);
      }
    } else {
      document.body.classList.toggle("keyboard-open", inputFocused);
    }
    if (maybeById("chat-sheet")?.classList.contains("open")) {
      const box = maybeById("chat-messages");
      if (box) box.scrollTop = box.scrollHeight;
    } else if (scrollActive && inputFocused) {
      requestAnimationFrame(scrollFocusedInputIntoView);
    }
  }
  var DISMISSIBLE_OVERLAYS = [
    { id: "confirm-modal", close: () => closeDeleteConfirm(true) },
    { id: "qr-modal", close: () => closeQrModal() },
    { id: "detail-modal", close: () => closeDetailModal() },
    { id: "prefs-modal", close: () => closePrefsModal() },
    { id: "chat-sheet", close: () => closeChatSheet() },
    { id: "help-sheet", close: () => closeHelpSheet() },
    { id: "notifications-sheet", close: () => closeNotificationsSheet() },
    { id: "activity-sheet", close: () => closeActivitySheet() },
    { id: "trash-sheet", close: () => closeTrashSheet() }
  ];
  function getTopOpenOverlay() {
    for (const entry of DISMISSIBLE_OVERLAYS) {
      if (maybeById(entry.id)?.classList.contains("open")) {
        return entry;
      }
    }
    return null;
  }
  function initEscapeKeyDismissal() {
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      const tagBox = maybeById("d-tag-suggestions");
      if (tagBox?.classList.contains("open")) {
        tagBox.classList.remove("open");
        e.preventDefault();
        return;
      }
      const top = getTopOpenOverlay();
      if (!top) return;
      e.preventDefault();
      top.close();
    });
  }
  function initHistoryNavigation() {
    if (typeof window.history?.pushState !== "function" || typeof window.history?.replaceState !== "function") {
      return;
    }
    const controller = createNavController({
      history: window.history,
      getSnapshot: () => createNavSnapshot(app.activeTab, app.filterState),
      applySnapshot: (snap) => {
        app.activeTab = snap.tab;
        app.filterState = cloneFilterState(snap.filter);
        const inp = maybeInputEl("filter-input");
        if (inp) inp.value = app.filterState.query;
        syncTabHighlights();
        render();
        const sa = maybeById("scroll-area");
        if (sa) sa.scrollTop = 0;
      },
      getTopOpenOverlay
    });
    setActiveNavController(controller);
    controller.init();
    if (typeof MutationObserver !== "undefined") {
      const observer = new MutationObserver(() => {
        controller.syncOverlaySentinel();
      });
      for (const entry of DISMISSIBLE_OVERLAYS) {
        const el = maybeById(entry.id);
        if (el) {
          observer.observe(el, { attributes: true, attributeFilter: ["class"] });
        }
      }
    }
    window.addEventListener("popstate", (e) => {
      controller.handlePopState(e.state);
    });
  }
  function boot() {
    initPullToRefresh();
    initHistoryNavigation();
    initEscapeKeyDismissal();
    setInterval(async () => {
      if (document.visibilityState === "hidden") return;
      if (!app.isOffline && app.outbox.length === 0) return;
      await probeConnection();
    }, 15e3);
    window.addEventListener("offline", () => {
      setOffline(true);
    });
    window.addEventListener("online", () => {
      recheckAuthIfLocked();
      probeConnection();
      connectLiveUpdates();
      syncAndRefresh(false);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        recheckAuthIfLocked();
        probeConnection();
        connectLiveUpdates();
        syncAndRefresh(false);
      } else {
        disconnectLiveUpdates();
      }
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", () => syncVisualViewport(true));
      window.visualViewport.addEventListener("scroll", () => syncVisualViewport(false));
    }
    document.addEventListener("focusin", () => {
      setTimeout(() => syncVisualViewport(true), 60);
      setTimeout(() => syncVisualViewport(true), 320);
    });
    document.addEventListener("focusout", () => setTimeout(() => syncVisualViewport(false), 140));
    syncVisualViewport(false);
    applyHouseholdConfig();
    setActiveUser(app.activeUser);
    applyCompactMode();
    applyPersonalOnly();
    applyShowIds();
    applyMode();
    applyTheme();
    if (window.matchMedia) {
      window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
        if (app.mode === "auto") applyMode();
      });
    }
    updateConnectionUI();
    render();
    checkAndConsumeAuthBootstrap().then((authed) => {
      if (!authed) return;
      loadHouseholdConfig();
      syncAndRefresh(false);
      connectLiveUpdates();
    });
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").then(updateAlertButtonState).catch(() => {
      });
    }
  }

  // src/household/static/ui/ts/actions.ts
  var refreshSeq = 0;
  async function refresh() {
    const seq = ++refreshSeq;
    try {
      const [projects, allTasks, presenceRows] = await Promise.all([
        api("/api/projects"),
        api("/api/tasks"),
        api("/api/presence").catch(() => null)
      ]);
      if (seq !== refreshSeq) return;
      const nextActions = allTasks.filter((t) => t.is_actionable);
      const blockedTasks = allTasks.filter(
        (t) => (t.status === "todo" || t.status === "in_progress") && (t.project_id == null || t.project_status === "active") && (t.blockers || []).length > 0
      );
      const completedTasks = allTasks.filter((t) => t.status === "done").sort((a, b) => (b.completed_at || b.updated_at || "").localeCompare(a.completed_at || a.updated_at || ""));
      app.stateCache = {
        projects,
        allTasks,
        nextActions,
        blockedTasks,
        completedTasks,
        presence: presenceRows !== null ? presenceRows : app.stateCache.presence || [],
        lastSyncedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      saveCache();
      setOffline(false);
      if (detailState.target && detailState.target.mode === "edit" && detailState.target.kind === "task" && detailState.target.id) {
        const targetId = detailState.target.id;
        const pendingChecklist = hasPendingChecklistOps(targetId);
        const liveTask = (app.stateCache.allTasks || []).find((t) => t.id === targetId);
        if (!pendingChecklist && liveTask && liveTask.metadata) {
          if (Array.isArray(liveTask.metadata.checklist)) {
            detailState.checklist = liveTask.metadata.checklist.map((i) => ({ id: String(i.id || ""), text: String(i.text || ""), done: Boolean(i.done) })).filter((i) => i.text);
          }
          detailState.checklistOrdered = Boolean(liveTask.metadata.checklist_ordered);
          renderDetailChecklist();
        }
      }
    } catch (rawErr) {
      if (seq !== refreshSeq) return;
      const err = rawErr;
      if (isConnectivityError(err)) {
        setOffline(true);
      } else {
        toast(`Error: ${err.message}`);
      }
    }
    render();
  }
  async function syncAndRefresh(showFeedback = false) {
    if (app.outbox.length > 0) {
      await flushOutbox();
    }
    await refresh();
    if (!app.isOffline && app.agentOutbox.length > 0 && app.agentStatus !== "error") {
      flushAgentOutbox();
    }
    if (showFeedback) {
      toast(app.isOffline ? "Still offline \u2014 server unreachable" : "Refreshed");
    }
  }
  async function syncSubscriptionScope(user) {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        await api("/api/push/subscribe", {
          method: "POST",
          body: JSON.stringify({ scope: user, subscription: sub.toJSON() })
        });
      }
    } catch {
    }
  }
  async function syncDeviceTimezone(user) {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (!tz) return;
      await api("/api/settings/timezone", {
        method: "POST",
        body: JSON.stringify({
          timezone: tz,
          scope: user || app.activeUser,
          set_default_if_unset: true,
          actor: user || app.activeUser
        })
      });
    } catch {
    }
  }
  function setActiveUser(user) {
    app.activeUser = user;
    localStorage.setItem("hh_active_user", user);
    const hdrUser = maybeById("header-user-label");
    if (hdrUser) hdrUser.textContent = user || "Household";
    document.querySelectorAll("#prefs-user-toggle button").forEach((btn) => {
      btn.classList.toggle("active", (btn.dataset.member || "").toLowerCase() === user.toLowerCase());
    });
    syncSubscriptionScope(user);
    syncDeviceTimezone(user);
    if (maybeById("prefs-modal")?.classList.contains("open")) {
      loadDigestPrefs(user);
      renderPrefsPresenceControls();
    }
    render();
  }
  async function loadDigestPrefs(user = app.activeUser) {
    const labelEl = maybeById("prefs-digest-user");
    const cb = maybeInputEl("prefs-digest-enabled");
    const timeEl = maybeInputEl("prefs-digest-time");
    if (labelEl) labelEl.textContent = user;
    if (!cb || !timeEl) return;
    try {
      const cfg = await api(
        `/api/settings/digest?scope=${encodeURIComponent(user)}`
      );
      cb.checked = Boolean(cfg.enabled);
      timeEl.value = cfg.time || "08:00";
      timeEl.disabled = !cb.checked;
    } catch {
    }
  }
  async function saveDigestPrefs() {
    const cb = maybeInputEl("prefs-digest-enabled");
    const timeEl = maybeInputEl("prefs-digest-time");
    if (!cb || !timeEl) return;
    const enabled = Boolean(cb.checked);
    const time = timeEl.value || "08:00";
    timeEl.disabled = !enabled;
    try {
      const saved = await api("/api/settings/digest", {
        method: "POST",
        body: JSON.stringify({ scope: app.activeUser, enabled, time, actor: app.activeUser })
      });
      toast(saved.enabled ? `Morning Briefing on (${saved.time})` : "Morning Briefing off");
    } catch (rawErr) {
      const err = rawErr;
      toast(`Could not save briefing setting: ${err.message}`);
    }
  }
  function formatRelativeTime(iso) {
    if (!iso) return "never";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const diffMin = Math.max(0, Math.round((Date.now() - d.getTime()) / 6e4));
    if (diffMin < 1) return "just now";
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.round(diffMin / 60);
    if (diffHr < 48) return `${diffHr}h ago`;
    const diffDay = Math.round(diffHr / 24);
    return `${diffDay}d ago`;
  }
  function renderPrefsPresenceControls() {
    const list = maybeById("prefs-places-status-list");
    if (!list) return;
    const places = getConfiguredPlaces();
    list.innerHTML = places.map((pl) => {
      const entry = getViewerPresence(pl.slug);
      const stateText = !entry ? "Unknown" : `${entry.present ? "Present" : "Away"} \xB7 ${entry.source} \xB7 ${formatRelativeTime(entry.updated_at)}`;
      const dotCls = entry && entry.present ? "prefs-dot ok" : "prefs-dot";
      const atCls = entry && entry.present ? "active" : "";
      const awayCls = entry && !entry.present ? "active" : "";
      const disabledAttr = app.isOffline ? "disabled" : "";
      return `
        <div class="prefs-place-row">
          <div class="prefs-place-info">
            <div class="prefs-place-name"><span class="${dotCls}" aria-hidden="true"></span>${escapeHtml(pl.label)}</div>
            <div class="prefs-place-meta">${escapeHtml(stateText)}</div>
          </div>
          <div class="user-toggle prefs-seg" role="group" aria-label="${escapeHtml(pl.label)} presence">
            <button type="button" class="${atCls}" ${disabledAttr} data-action="set-manual-presence" data-slug="${escapeHtml(pl.slug)}" data-present="true">At ${escapeHtml(pl.label)}</button>
            <button type="button" class="${awayCls}" ${disabledAttr} data-action="set-manual-presence" data-slug="${escapeHtml(pl.slug)}" data-present="false">Away</button>
          </div>
        </div>
      `;
    }).join("");
  }
  function applyPersonalOnly() {
    const allBtn = maybeById("scope-filter-all");
    const personalBtn = maybeById("scope-filter-personal");
    if (allBtn) allBtn.classList.toggle("active", !app.personalOnly);
    if (personalBtn) personalBtn.classList.toggle("active", app.personalOnly);
    const findBtn = maybeById("filter-personal-btn");
    if (findBtn) findBtn.classList.toggle("active", app.personalOnly);
  }
  function setPersonalOnly(flag) {
    app.personalOnly = !!flag;
    try {
      localStorage.setItem(PERSONAL_ONLY_KEY, app.personalOnly ? "true" : "false");
    } catch {
    }
    applyPersonalOnly();
    render();
  }
  function togglePersonalOnly() {
    setPersonalOnly(!app.personalOnly);
  }
  function togglePlaceShowAll() {
    app.placeShowAll = !app.placeShowAll;
    try {
      localStorage.setItem(PLACE_SHOW_ALL_KEY, app.placeShowAll ? "true" : "false");
    } catch {
    }
    render();
  }
  async function setManualPresence(slug, present) {
    if (app.isOffline) {
      toast("Presence override requires a connection \u2014 tap 'Show all' offline");
      return;
    }
    const existing = getViewerPresence(slug);
    try {
      const res = await api("/api/presence", {
        method: "POST",
        body: JSON.stringify({
          member: app.activeUser,
          place: slug,
          present,
          expected_updated_at: existing ? existing.updated_at : null
        })
      });
      if (res.stale) {
        toast("Kept newer Geofency update");
      } else {
        toast(`${placeLabel(slug)}: ${present ? "Present" : "Away"}`);
      }
      await refresh();
      renderPrefsPresenceControls();
    } catch (rawErr) {
      const err = rawErr;
      if (isConnectivityError(err)) {
        setOffline(true);
        toast("Presence override requires a connection \u2014 tap 'Show all' offline");
      } else {
        toast(`Error: ${err.message}`);
      }
    }
  }
  function renderPrefsSyncInfo() {
    const syncInfo = maybeById("prefs-sync-info");
    if (!syncInfo) return;
    const last = app.stateCache.lastSyncedAt ? new Date(app.stateCache.lastSyncedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "Never";
    const backendVal = `${app.isOffline ? "Offline" : "Connected"}${app.outbox.length ? ` (${app.outbox.length} queued)` : ""}`;
    const backendDot = app.isOffline ? "warn" : "ok";
    const agentStateLabel = app.agentStatus === "error" ? "Unavailable" : app.isOffline ? "Offline" : "Ready";
    const agentVal = `${agentStateLabel}${app.agentOutbox.length ? ` (${app.agentOutbox.length} queued)` : ""}`;
    const agentDot = agentStateLabel === "Ready" ? "ok" : "warn";
    const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const rows = [
      { key: "Backend", val: backendVal, dot: backendDot },
      ...isFeatureEnabled("agent") ? [{ key: "Agent", val: agentVal, dot: agentDot }] : [],
      { key: "Auth", val: getAuthStatusLabel() },
      { key: "Last sync", val: last },
      { key: "Timezone", val: localTz }
    ];
    syncInfo.innerHTML = rows.map(
      (r) => `
        <div class="prefs-kv-row">
          <span class="prefs-kv-key">${escapeHtml(r.key)}</span>
          <span class="prefs-kv-val">${r.dot ? `<span class="prefs-dot ${r.dot}" aria-hidden="true"></span>` : ""}${escapeHtml(r.val)}</span>
        </div>
      `
    ).join("");
  }
  var activePrefsTab = "general";
  function setPrefsTab(tab) {
    activePrefsTab = tab;
    document.querySelectorAll(".prefs-tabs .detail-tab").forEach((btn) => {
      const active = btn.dataset.ptab === tab;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    ["general", "alerts", "tools", "help"].forEach((t) => {
      const pane = maybeById(`prefs-pane-${t}`);
      if (pane) pane.classList.toggle("active", t === tab);
    });
    const body = document.querySelector("#prefs-modal .prefs-body");
    if (body) body.scrollTop = 0;
  }
  function openPrefsModal() {
    if (reopenHelpOnPrefs) {
      openHelpSheet(activeHelpTab);
      return;
    }
    setPrefsTab(activePrefsTab);
    updateAlertButtonState();
    loadDigestPrefs(app.activeUser);
    renderPrefsPresenceControls();
    renderPrefsSyncInfo();
    byId("prefs-modal").classList.add("open");
    refreshAuthStatus().then(() => {
      if (maybeById("prefs-modal")?.classList.contains("open")) {
        renderPrefsSyncInfo();
      }
    });
  }
  function closePrefsModal() {
    byId("prefs-modal").classList.remove("open");
  }
  function openQrModal() {
    closePrefsModal();
    const url = window.location.origin;
    const qr = qrcode_default(0, "M");
    qr.addData(url);
    qr.make();
    const svgWrap = maybeById("qr-svg");
    if (svgWrap) {
      svgWrap.innerHTML = qr.createSvgTag({ scalable: true, margin: 2 });
      const svg = svgWrap.querySelector("svg");
      if (svg) {
        svg.style.width = "100%";
        svg.style.height = "100%";
        svg.style.display = "block";
      }
    }
    const urlEl = maybeById("qr-url");
    if (urlEl) urlEl.textContent = url;
    byId("qr-modal").classList.add("open");
  }
  function closeQrModal() {
    maybeById("qr-modal")?.classList.remove("open");
  }
  async function copyQrUrl() {
    const url = window.location.origin;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(url);
        toast("App link copied");
        return;
      }
    } catch {
    }
    toast(url);
  }
  var helpDocCache = {};
  var helpGuideState = {};
  var activeHelpTab = "walkthroughs";
  var renderedHelpTab = null;
  var reopenHelpOnPrefs = false;
  function saveHelpGuideState() {
    if (!renderedHelpTab) return;
    const container = maybeById("help-content");
    if (!container) return;
    const scrollArea = container.parentElement;
    const openIndices = [];
    container.querySelectorAll("details.guide-section").forEach((el, idx) => {
      if (el.open) openIndices.push(idx);
    });
    helpGuideState[renderedHelpTab] = {
      scrollTop: scrollArea ? scrollArea.scrollTop : 0,
      openIndices
    };
  }
  function restoreHelpGuideState(tab) {
    const container = maybeById("help-content");
    if (!container) return;
    const saved = helpGuideState[tab];
    const scrollArea = container.parentElement;
    if (saved) {
      const openSet = new Set(saved.openIndices);
      container.querySelectorAll("details.guide-section").forEach((el, idx) => {
        el.open = openSet.has(idx);
      });
      if (scrollArea) scrollArea.scrollTop = saved.scrollTop;
    } else if (scrollArea) {
      scrollArea.scrollTop = 0;
    }
  }
  function openHelpSheet(tab = "walkthroughs") {
    reopenHelpOnPrefs = false;
    closePrefsModal();
    byId("help-sheet").classList.add("open");
    setHelpTab(tab);
  }
  function closeHelpSheet() {
    saveHelpGuideState();
    reopenHelpOnPrefs = true;
    maybeById("help-sheet")?.classList.remove("open");
  }
  function backToPrefsFromHelp() {
    saveHelpGuideState();
    reopenHelpOnPrefs = false;
    maybeById("help-sheet")?.classList.remove("open");
    openPrefsModal();
  }
  async function setHelpTab(tab) {
    const helpSheet = maybeById("help-sheet");
    if (renderedHelpTab && helpSheet?.classList.contains("open")) {
      saveHelpGuideState();
    }
    activeHelpTab = tab;
    maybeById("help-tab-walkthroughs")?.classList.toggle("active", tab === "walkthroughs");
    maybeById("help-tab-user-guide")?.classList.toggle("active", tab === "user-guide");
    maybeById("help-tab-power-user")?.classList.toggle("active", tab === "power-user");
    maybeById("help-tab-agent")?.classList.toggle("active", tab === "agent");
    const container = maybeById("help-content");
    if (!container) return;
    const cached = helpDocCache[tab];
    if (cached) {
      container.innerHTML = renderGuideDocument(cached, false);
      renderedHelpTab = tab;
      restoreHelpGuideState(tab);
      return;
    }
    renderedHelpTab = null;
    container.innerHTML = `<div class="empty">Loading guide\u2026</div>`;
    try {
      const res = await api(`/api/docs/${tab}`, {}, 5e3);
      helpDocCache[tab] = res.markdown || "";
      if (activeHelpTab === tab) {
        container.innerHTML = renderGuideDocument(helpDocCache[tab] || "", false);
        renderedHelpTab = tab;
        restoreHelpGuideState(tab);
      }
    } catch {
      if (activeHelpTab === tab) {
        container.innerHTML = `<div class="empty">Unable to load guide right now. Reconnect to your Household server and try again.</div>`;
      }
    }
  }
  var notificationRows = [];
  var notificationsHasMore = false;
  var NOTIFICATIONS_PAGE_SIZE = 30;
  async function openNotificationsSheet() {
    closePrefsModal();
    byId("notifications-sheet").classList.add("open");
    await loadNotificationsSheet(false);
  }
  function closeNotificationsSheet() {
    byId("notifications-sheet").classList.remove("open");
  }
  function renderNotificationRows() {
    const box = byId("notifications-content");
    if (!notificationRows.length) {
      box.innerHTML = `<div class="empty">No past notifications yet.</div>`;
      return;
    }
    const cards = notificationRows.map((n) => {
      const when = formatActivityTime(n.created_at);
      const deliveryNote = n.action === "push_failed" ? `<span class="badge badge-warn">Delivery failed</span>` : n.action === "push_no_devices" ? `<span class="badge badge-neutral">No subscribed devices</span>` : "";
      const errHtml = Array.isArray(n.errors) && n.errors.length ? `<div style="margin-top:6px;font-size:12px;color:var(--danger);word-break:break-word;">${escapeHtml(n.errors[0])}</div>` : "";
      return `
        <div class="card" style="padding:12px 14px;">
          <div class="card-main" style="width:100%;">
            <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div style="font-size:15px;font-weight:700;color:var(--text);">${escapeHtml(n.title)}</div>
              <span style="font-size:12px;color:var(--muted);white-space:nowrap;">${escapeHtml(when)}</span>
            </div>
            ${n.body ? `<div style="margin-top:6px;font-size:14px;line-height:1.45;color:var(--text);white-space:pre-wrap;word-break:break-word;">${escapeHtml(n.body)}</div>` : ""}
            ${errHtml}
            <div class="meta-row" style="margin-top:8px;">
              ${scopeBadge(n.scope)}
              ${deliveryNote}
            </div>
          </div>
        </div>
      `;
    }).join("");
    const moreBtn = notificationsHasMore ? `<button type="button" class="mini-btn" style="width:100%;padding:10px;margin-top:4px;" data-action="load-notifications" data-more="true">Load older notifications\u2026</button>` : `<div style="text-align:center;font-size:12px;color:var(--muted);padding:8px 0;">Showing ${notificationRows.length} notification${notificationRows.length === 1 ? "" : "s"}</div>`;
    box.innerHTML = cards + moreBtn;
  }
  async function loadNotificationsSheet(append = false) {
    const box = byId("notifications-content");
    if (!append) {
      notificationRows = [];
      notificationsHasMore = false;
      box.innerHTML = `<div class="empty">Loading notifications\u2026</div>`;
    }
    try {
      const params = new URLSearchParams({ limit: String(NOTIFICATIONS_PAGE_SIZE) });
      if (app.activeUser) {
        params.set("scope", app.activeUser);
      }
      if (append && notificationRows.length) {
        params.set("before_id", String(notificationRows[notificationRows.length - 1].id));
      }
      const rows = await api(`/api/notifications?${params.toString()}`);
      notificationsHasMore = Array.isArray(rows) && rows.length === NOTIFICATIONS_PAGE_SIZE;
      notificationRows = append ? [...notificationRows, ...rows || []] : rows || [];
      renderNotificationRows();
    } catch (rawErr) {
      const err = rawErr;
      if (!append) {
        box.innerHTML = `<div class="empty">Could not load notifications: ${escapeHtml(err.message)}</div>`;
      } else {
        toast(`Could not load more: ${err.message}`);
      }
    }
  }
  var activityFilter = "all";
  var activityRows = [];
  var activityHasMore = false;
  var ACTIVITY_PAGE_SIZE = 25;
  async function openActivitySheet() {
    closePrefsModal();
    applyShowIds();
    byId("activity-sheet").classList.add("open");
    await loadActivitySheet(false);
  }
  function closeActivitySheet() {
    byId("activity-sheet").classList.remove("open");
  }
  function setActivityFilter(filter) {
    activityFilter = filter;
    ["all", "auto", "dependency", "task"].forEach((k) => {
      const btn = maybeById(`act-filter-${k === "dependency" ? "dep" : k}`);
      if (btn) btn.classList.toggle("active", k === filter);
    });
    loadActivitySheet(false);
  }
  function formatActivityTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  function formatActivitySummary(ev) {
    const d = ev.details || {};
    if (ev.entity_type === "notification") {
      const parts2 = [];
      if (d.title || d.body) parts2.push(`${d.title || "Notification"}: ${d.body || ""}`.trim());
      if (typeof d.sent === "number") parts2.push(`sent ${d.sent}/${d.matched_devices ?? d.sent}`);
      if (Array.isArray(d.errors) && d.errors.length) parts2.push(`err: ${d.errors[0]}`);
      return parts2.join(" \xB7 ");
    }
    const parts = [];
    if (d.note) parts.push(String(d.note));
    if (d.title) parts.push(`"${d.title}"`);
    if (d.source_query) parts.push(`query: ${d.source_query}`);
    if (d.error) parts.push(`Error: ${d.error}`);
    if (d.timezone) parts.push(`TZ: ${d.timezone}`);
    if (typeof d.ops_count === "number") parts.push(`${d.ops_count} checklist op(s)`);
    if (d.from_scope && d.to_scope) parts.push(`${d.from_scope} \u2192 ${d.to_scope}`);
    return parts.join(" \xB7 ");
  }
  function renderActivityRows() {
    const box = byId("activity-content");
    if (!activityRows.length) {
      box.innerHTML = `<div class="empty">No matching activity events yet.</div>`;
      return;
    }
    const cards = activityRows.map((ev) => {
      const when = formatActivityTime(ev.created_at);
      const summary = formatActivitySummary(ev);
      const isAuto = ["gmail-monitor", "reminder-monitor", "notifications", "system"].includes(
        String(ev.actor || "").toLowerCase()
      );
      const actorStyle = isAuto ? "background:var(--accent-soft);color:var(--accent-text);border-color:var(--accent-border);" : "";
      return `
        <div class="card" style="padding:10px 12px;">
          <div class="card-main">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div style="font-size:13px;font-weight:700;">
                ${escapeHtml(ev.entity_type)}:${escapeHtml(ev.entity_id)} \xB7 ${escapeHtml(ev.action)}
              </div>
              <span style="font-size:11px;color:var(--muted);">${escapeHtml(when)}</span>
            </div>
            ${summary ? `<div style="margin-top:4px;font-size:13px;color:var(--text);word-break:break-word;">${escapeHtml(summary)}</div>` : ""}
            <div class="meta-row" style="margin-top:5px;">
              <span class="pill" style="${actorStyle}">${escapeHtml(ev.actor)}</span>
            </div>
          </div>
        </div>
      `;
    }).join("");
    const moreBtn = activityHasMore ? `<button type="button" class="mini-btn" style="width:100%;padding:10px;margin-top:4px;" data-action="load-activity" data-more="true">Load older events\u2026</button>` : `<div style="text-align:center;font-size:12px;color:var(--muted);padding:8px 0;">Showing ${activityRows.length} event${activityRows.length === 1 ? "" : "s"} (end of log)</div>`;
    box.innerHTML = cards + moreBtn;
  }
  async function loadActivitySheet(append = false) {
    const box = byId("activity-content");
    if (!append) {
      activityRows = [];
      activityHasMore = false;
      box.innerHTML = `<div class="empty">Loading activity\u2026</div>`;
    }
    try {
      const params = new URLSearchParams({ limit: String(ACTIVITY_PAGE_SIZE) });
      if (append && activityRows.length) {
        params.set("before_id", String(activityRows[activityRows.length - 1].id));
      }
      if (activityFilter === "auto") {
        params.set("automations_only", "true");
      } else if (activityFilter === "dependency" || activityFilter === "task") {
        params.set("entity_type", activityFilter);
      }
      const rows = await api(`/api/activity?${params.toString()}`);
      activityHasMore = Array.isArray(rows) && rows.length === ACTIVITY_PAGE_SIZE;
      activityRows = append ? [...activityRows, ...rows || []] : rows || [];
      renderActivityRows();
    } catch (rawErr) {
      const err = rawErr;
      if (!append) {
        box.innerHTML = `<div class="empty">Could not load activity: ${escapeHtml(err.message)}</div>`;
      } else {
        toast(`Could not load more: ${err.message}`);
      }
    }
  }
  async function openTrashSheet() {
    closePrefsModal();
    byId("trash-sheet").classList.add("open");
    await loadTrashSheet();
  }
  function closeTrashSheet() {
    byId("trash-sheet").classList.remove("open");
  }
  function formatTrashDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso).slice(0, 10) : d.toLocaleDateString([], { month: "short", day: "numeric" });
  }
  async function loadTrashSheet() {
    const box = byId("trash-content");
    const emptyBtn = maybeById("empty-trash-btn");
    box.innerHTML = `<div class="empty">Loading Trash...</div>`;
    try {
      const data = await api("/api/trash");
      const projects = data.projects || [];
      const tasks = data.tasks || [];
      const total = projects.length + tasks.length;
      if (emptyBtn) emptyBtn.style.display = total > 0 ? "inline-flex" : "none";
      if (total === 0) {
        box.innerHTML = `<div class="empty">Trash is empty.</div>`;
        return;
      }
      const parts = [];
      if (projects.length) {
        parts.push(`<div class="section-title">Trashed Projects (${projects.length})</div>`);
        for (const p of projects) {
          const when = formatTrashDate(p.deleted_at);
          parts.push(`
          <div class="card">
            <div class="card-main">
              <div class="card-title">${escapeHtml(p.title)}${idTag(p.id)}</div>
              <div class="meta-row">
                <span class="pill">${escapeHtml(p.scope)}</span>
                ${when ? `<span class="pill">Deleted ${escapeHtml(when)}</span>` : ""}
              </div>
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0;">
              <button type="button" class="mini-btn" data-action="restore-from-trash" data-kind="project" data-id="${escapeHtml(p.id)}">Restore</button>
              <button type="button" class="mini-btn" style="color:var(--danger);" data-action="purge-from-trash" data-kind="project" data-id="${escapeHtml(p.id)}" aria-label="Delete forever">\xD7</button>
            </div>
          </div>
        `);
        }
      }
      if (tasks.length) {
        parts.push(`<div class="section-title">Trashed Tasks (${tasks.length})</div>`);
        for (const t of tasks) {
          const when = formatTrashDate(t.deleted_at);
          parts.push(`
          <div class="card">
            <div class="card-main">
              <div class="card-title">${escapeHtml(t.title)}${idTag(t.id)}</div>
              <div class="meta-row">
                <span class="pill">${escapeHtml(t.scope)}</span>
                ${t.project_title ? `<span class="pill">${escapeHtml(t.project_title)}</span>` : ""}
                ${when ? `<span class="pill">Deleted ${escapeHtml(when)}</span>` : ""}
              </div>
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0;">
              <button type="button" class="mini-btn" data-action="restore-from-trash" data-kind="task" data-id="${escapeHtml(t.id)}">Restore</button>
              <button type="button" class="mini-btn" style="color:var(--danger);" data-action="purge-from-trash" data-kind="task" data-id="${escapeHtml(t.id)}" aria-label="Delete forever">\xD7</button>
            </div>
          </div>
        `);
        }
      }
      box.innerHTML = parts.join("");
    } catch (rawErr) {
      const err = rawErr;
      box.innerHTML = `<div class="empty">Could not load Trash: ${escapeHtml(err.message)}</div>`;
    }
  }
  async function restoreFromTrash(kind, id) {
    try {
      if (kind === "project") {
        await api(`/api/projects/${encodeURIComponent(id)}/restore?actor=${encodeURIComponent(app.activeUser)}`, {
          method: "POST"
        });
      } else {
        await api(`/api/tasks/${encodeURIComponent(id)}/restore`, {
          method: "POST",
          body: JSON.stringify({ actor: app.activeUser })
        });
      }
      toast(kind === "project" ? "Project restored" : "Task restored");
      await loadTrashSheet();
      refresh();
    } catch (rawErr) {
      const err = rawErr;
      toast(`Error restoring: ${err.message}`);
    }
  }
  async function purgeFromTrash(kind, id) {
    if (!confirm("Permanently delete this item? This cannot be undone.")) return;
    try {
      if (kind === "project") {
        await api(
          `/api/projects/${encodeURIComponent(id)}?delete_tasks=true&permanent=true&actor=${encodeURIComponent(app.activeUser)}`,
          {
            method: "DELETE"
          }
        );
      } else {
        await api(`/api/tasks/${encodeURIComponent(id)}?permanent=true&actor=${encodeURIComponent(app.activeUser)}`, {
          method: "DELETE"
        });
      }
      toast("Permanently deleted");
      await loadTrashSheet();
    } catch (rawErr) {
      const err = rawErr;
      toast(`Error deleting: ${err.message}`);
    }
  }
  async function emptyTrashFromUI() {
    if (!confirm("Permanently delete everything in Trash? This cannot be undone.")) return;
    try {
      await api("/api/trash/empty", {
        method: "POST",
        body: JSON.stringify({ actor: app.activeUser })
      });
      toast("Trash emptied");
      await loadTrashSheet();
    } catch (rawErr) {
      const err = rawErr;
      toast(`Error emptying Trash: ${err.message}`);
    }
  }
  function setTab(tab) {
    app.filterState = defaultFilterState();
    const inp = maybeInputEl("filter-input");
    if (inp) inp.value = "";
    app.activeTab = tab;
    syncTabHighlights();
    render();
    pushNavState();
    const scrollArea = maybeById("scroll-area");
    if (scrollArea) scrollArea.scrollTop = 0;
    const stale = !app.stateCache.lastSyncedAt || Date.now() - new Date(app.stateCache.lastSyncedAt).getTime() > 3e4;
    if (!app.isOffline && stale) refresh();
  }
  function applyCompactMode() {
    document.body.classList.toggle("compact", app.compactMode);
    const det = maybeById("density-detailed");
    const cmp = maybeById("density-compact");
    if (det) det.classList.toggle("active", !app.compactMode);
    if (cmp) cmp.classList.toggle("active", app.compactMode);
  }
  function setCompactMode(flag) {
    app.compactMode = !!flag;
    localStorage.setItem("hh_compact_mode", app.compactMode ? "true" : "false");
    applyCompactMode();
  }
  var VALID_THEMES = /* @__PURE__ */ new Set(["linen", "sage", "plum", "classic"]);
  var VALID_MODES = /* @__PURE__ */ new Set(["auto", "light", "dark"]);
  function updateThemeColorMeta() {
    const meta = maybeById("meta-theme-color");
    if (!meta) return;
    const bg = getComputedStyle(document.body).getPropertyValue("--bg").trim();
    if (bg) meta.setAttribute("content", bg);
  }
  function applyMode() {
    const m = VALID_MODES.has(app.mode) ? app.mode : "auto";
    app.mode = m;
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const dark = m === "dark" || m === "auto" && prefersDark;
    document.documentElement.setAttribute("data-mode", dark ? "dark" : "light");
    for (const name of VALID_MODES) {
      maybeById(`mode-${name}`)?.classList.toggle("active", name === m);
    }
    updateThemeColorMeta();
  }
  function setMode(name) {
    app.mode = VALID_MODES.has(name) ? name : "auto";
    localStorage.setItem("hh_mode", app.mode);
    applyMode();
  }
  function applyTheme() {
    const t = VALID_THEMES.has(app.theme) ? app.theme : "linen";
    app.theme = t;
    if (t === "linen") {
      document.body.removeAttribute("data-theme");
    } else {
      document.body.setAttribute("data-theme", t);
    }
    for (const name of VALID_THEMES) {
      maybeById(`theme-${name}`)?.classList.toggle("active", name === t);
    }
    updateThemeColorMeta();
  }
  function setTheme(name) {
    app.theme = VALID_THEMES.has(name) ? name : "linen";
    localStorage.setItem("hh_theme", app.theme);
    applyTheme();
  }
  function applyShowIds() {
    document.body.classList.toggle("show-ids", app.showIds);
    const cb = maybeInputEl("dev-show-ids");
    if (cb) cb.checked = app.showIds;
  }
  function setShowIds(flag) {
    app.showIds = !!flag;
    localStorage.setItem("hh_show_ids", app.showIds ? "true" : "false");
    applyShowIds();
  }
  var inFlightCompletions = /* @__PURE__ */ new Set();
  async function completeTask(taskId, btnEl = null) {
    if (inFlightCompletions.has(taskId)) return;
    const existing = (app.stateCache.nextActions || []).find((t) => t.id === taskId) || (app.stateCache.allTasks || []).find((t) => t.id === taskId);
    const payload = { actor: app.activeUser };
    if (existing && existing.recurrence) {
      payload.expected_due_at = existing.due_at || null;
    }
    if (app.isOffline) {
      enqueueAction({ kind: "complete_task", taskId, payload });
      toast("Saved offline \u2014 will mark done when reconnected");
      render();
      return;
    }
    inFlightCompletions.add(taskId);
    if (btnEl) {
      btnEl.classList.add("is-done");
      btnEl.setAttribute("aria-pressed", "true");
    }
    try {
      const res = await api(`/api/tasks/${encodeURIComponent(taskId)}/complete`, {
        method: "POST",
        body: JSON.stringify(payload)
      });
      const unblocked = (res.newly_unblocked || []).length;
      const nxt = res.next_occurrence;
      const undoOpts = res.already_rolled ? null : { actionLabel: "Undo", duration: 4500, onAction: () => reopenTask(taskId) };
      if (res.already_rolled) {
        toast(nxt && nxt.due_at ? `Already completed (next: ${nxt.due_at})` : "Already completed");
      } else if (nxt && unblocked) {
        toast(`Done! Next: ${nxt.due_at} \xB7 Unblocked ${unblocked}`, undoOpts);
      } else if (nxt) {
        toast(`Done! Next occurrence: ${nxt.due_at}`, undoOpts);
      } else if (unblocked) {
        toast(`Done! Unblocked ${unblocked} task(s)`, undoOpts);
      } else {
        toast("Marked done", undoOpts);
      }
      refresh();
      if (existing && existing.project_id && !res.already_rolled && !res.rolled_in_place && !res.next_occurrence) {
        const proj = (app.stateCache.projects || []).find((p) => p.id === existing.project_id);
        if (proj && proj.status === "active" && !proj._queued) {
          const hasOtherOpen = (app.stateCache.allTasks || []).some(
            (t) => t.project_id === proj.id && t.id !== taskId && (t.status === "todo" || t.status === "in_progress")
          ) || (res.newly_unblocked || []).some((t) => t.project_id === proj.id);
          if (!hasOtherOpen) {
            const doneCount = (app.stateCache.allTasks || []).filter(
              (t) => t.project_id === proj.id && t.id !== taskId && t.status === "done"
            ).length + 1;
            openProjectEmptyPrompt(proj, doneCount);
          }
        }
      }
    } catch (rawErr) {
      const err = rawErr;
      if (isConnectivityError(err)) {
        setOffline(true);
        enqueueAction({ kind: "complete_task", taskId, payload });
        toast("Saved offline \u2014 will mark done when reconnected");
        render();
      } else {
        if (btnEl) {
          btnEl.classList.remove("is-done");
          btnEl.setAttribute("aria-pressed", "false");
        }
        toast(`Error: ${err.message}`);
      }
    } finally {
      inFlightCompletions.delete(taskId);
    }
  }
  var quickAddTagCandidates = [];
  var quickAddTagActiveIdx = -1;
  function parseQuickAddInput(raw) {
    const titleParts = [];
    const tags = [];
    for (const tok of String(raw || "").trim().split(/\s+/)) {
      if (!tok) continue;
      if (tok.startsWith("#")) {
        const slug = normalizeTagSlug(tok);
        if (slug) {
          if (!tags.includes(slug)) tags.push(slug);
          continue;
        }
      }
      titleParts.push(tok);
    }
    return { title: titleParts.join(" "), tags };
  }
  function getActiveQuickAddHashToken(inp) {
    const val = inp.value || "";
    const pos = typeof inp.selectionStart === "number" ? inp.selectionStart : val.length;
    const before = val.slice(0, pos);
    const m = /(?:^|\s)(#[^\s]*)$/.exec(before);
    if (!m) return null;
    const token = m[1];
    return {
      start: pos - token.length,
      end: pos,
      token,
      query: normalizeTagSlug(token)
    };
  }
  function collectQuickAddTagCandidates(projectId, query, alreadyTags) {
    const seen = new Set(alreadyTags || []);
    const ordered = [];
    const projTasks = projectId ? (app.stateCache.allTasks || []).filter((t) => t.project_id === projectId) : [];
    for (const entry of collectTagsFromTasks(projTasks)) {
      if (!seen.has(entry.tag)) {
        seen.add(entry.tag);
        ordered.push(entry.tag);
      }
    }
    for (const entry of collectKnownTags()) {
      if (!seen.has(entry.tag)) {
        seen.add(entry.tag);
        ordered.push(entry.tag);
      }
    }
    if (!query) return ordered.slice(0, 10);
    const prefixMatches = ordered.filter((tag) => tag.startsWith(query));
    const substrMatches = ordered.filter((tag) => !tag.startsWith(query) && tag.includes(query));
    return [...prefixMatches, ...substrMatches].slice(0, 10);
  }
  function hideQuickAddTagPicker() {
    const picker = maybeById("quick-add-tag-picker");
    quickAddTagCandidates = [];
    quickAddTagActiveIdx = -1;
    if (picker) {
      picker.classList.remove("open");
      picker.innerHTML = "";
    }
  }
  function updateQuickAddTagPickerHighlight() {
    const picker = maybeById("quick-add-tag-picker");
    if (!picker) return;
    const btns = picker.querySelectorAll(".tag-sug-btn");
    btns.forEach((btn, idx) => {
      btn.classList.toggle("active", idx === quickAddTagActiveIdx);
    });
  }
  function renderQuickAddTagPicker() {
    const form = maybeById("inline-quick-add-form");
    const inp = maybeInputEl("inline-quick-add");
    const picker = maybeById("quick-add-tag-picker");
    if (!form || !inp || !picker) return;
    const active = getActiveQuickAddHashToken(inp);
    if (!active) {
      hideQuickAddTagPicker();
      return;
    }
    const otherText = inp.value.slice(0, active.start) + " " + inp.value.slice(active.end);
    const alreadyTags = parseQuickAddInput(otherText).tags;
    const candidates = collectQuickAddTagCandidates(form.dataset.projectId || "", active.query, alreadyTags);
    if (!candidates.length) {
      hideQuickAddTagPicker();
      return;
    }
    quickAddTagCandidates = candidates;
    if (quickAddTagActiveIdx >= candidates.length) quickAddTagActiveIdx = -1;
    picker.innerHTML = `<span style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--muted);margin-right:2px;">Tags</span>` + candidates.map(
      (tag, idx) => `<button type="button" class="tag-sug-btn${idx === quickAddTagActiveIdx ? " active" : ""}" role="option" data-mousedown-action="prevent" data-action="apply-quick-add-tag" data-tag="${escapeHtml(tag)}">#${escapeHtml(tag)}</button>`
    ).join("");
    picker.classList.add("open");
  }
  function applyQuickAddTagSuggestion(slug) {
    const inp = maybeInputEl("inline-quick-add");
    if (!inp) return;
    const active = getActiveQuickAddHashToken(inp);
    if (!active) {
      hideQuickAddTagPicker();
      return;
    }
    const val = inp.value || "";
    const before = val.slice(0, active.start);
    const after = val.slice(active.end);
    const needsSpace = !after || !/^\s/.test(after);
    const inserted = `#${slug}${needsSpace ? " " : ""}`;
    inp.value = before + inserted + after;
    const nextPos = before.length + inserted.length;
    inp.focus();
    if (typeof inp.setSelectionRange === "function") {
      inp.setSelectionRange(nextPos, nextPos);
    }
    hideQuickAddTagPicker();
  }
  function handleQuickAddKeydown(e) {
    const picker = maybeById("quick-add-tag-picker");
    const open = Boolean(picker && picker.classList.contains("open") && quickAddTagCandidates.length);
    if (!open) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      quickAddTagActiveIdx = (quickAddTagActiveIdx + 1) % quickAddTagCandidates.length;
      updateQuickAddTagPickerHighlight();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      quickAddTagActiveIdx = quickAddTagActiveIdx <= 0 ? quickAddTagCandidates.length - 1 : quickAddTagActiveIdx - 1;
      updateQuickAddTagPickerHighlight();
    } else if (e.key === "Tab") {
      e.preventDefault();
      const pick = quickAddTagCandidates[quickAddTagActiveIdx >= 0 ? quickAddTagActiveIdx : 0];
      if (pick) applyQuickAddTagSuggestion(pick);
    } else if (e.key === "Enter" && quickAddTagActiveIdx >= 0) {
      e.preventDefault();
      const pick = quickAddTagCandidates[quickAddTagActiveIdx];
      if (pick) applyQuickAddTagSuggestion(pick);
    } else if (e.key === "Escape") {
      e.preventDefault();
      hideQuickAddTagPicker();
    }
  }
  function syncInlineQuickAdd(proj) {
    const form = maybeById("inline-quick-add-form");
    const inp = maybeInputEl("inline-quick-add");
    if (!form || !inp) return;
    if (proj && !app.filterState.includeDone && !app.filterState.blockedOnly && !proj._queued) {
      const prevProjId = form.dataset.projectId || "";
      form.dataset.projectId = proj.id;
      inp.placeholder = `+ Add ${proj.status === "list" ? "item" : "task"} to ${proj.title} (#tag)...`;
      if (prevProjId !== proj.id) {
        inp.value = "";
        hideQuickAddTagPicker();
      }
      form.style.display = "";
    } else {
      form.style.display = "none";
      form.dataset.projectId = "";
      hideQuickAddTagPicker();
    }
  }
  async function submitInlineQuickAdd() {
    const form = maybeById("inline-quick-add-form");
    const inp = maybeInputEl("inline-quick-add");
    if (!form || !inp) return;
    const projectId = form.dataset.projectId || "";
    if (!projectId) return;
    const parsed = parseQuickAddInput(inp.value);
    const title = parsed.title;
    if (!title) {
      if (parsed.tags.length) toast("Enter a title in addition to #tags");
      inp.focus();
      return;
    }
    const scope = defaultScopeForProject(projectId);
    const tags = Array.from(/* @__PURE__ */ new Set([...app.filterState.tags, ...parsed.tags]));
    const payload = buildTaskCreatePayload({
      title,
      projectId,
      scope,
      priority: "inherit",
      tags: tags.length ? tags : void 0,
      actor: app.activeUser
    });
    const savedInputText = inp.value;
    inp.value = "";
    hideQuickAddTagPicker();
    inp.focus();
    if (app.isOffline) {
      enqueueAction({ kind: "create_task", payload });
      toast("Queued offline \u2014 will sync when reconnected");
      render();
      return;
    }
    try {
      await api("/api/tasks", { method: "POST", body: JSON.stringify(payload) });
      const tagNote = parsed.tags.length ? ` (${parsed.tags.map((t) => `#${t}`).join(" ")})` : "";
      toast(`Added "${title}"${tagNote}`);
      await refresh();
    } catch (rawErr) {
      const err = rawErr;
      if (isConnectivityError(err)) {
        setOffline(true);
        enqueueAction({ kind: "create_task", payload });
        toast("Queued offline \u2014 will sync when reconnected");
        render();
      } else {
        if (!inp.value) inp.value = savedInputText;
        toast(`Error: ${err.message}`);
      }
    }
  }
  async function reopenTask(taskId, btnEl = null) {
    const payload = { actor: app.activeUser };
    if (btnEl) {
      btnEl.classList.remove("is-done");
      btnEl.setAttribute("aria-pressed", "false");
    }
    try {
      const res = await api(`/api/tasks/${encodeURIComponent(taskId)}/reopen`, {
        method: "POST",
        body: JSON.stringify(payload)
      });
      const removed = (res.removed_spawned_task_ids || []).length;
      if (res.rolled_back) {
        toast("Undid last completion \u2014 restored previous dates");
      } else {
        toast(removed ? "Reopened (removed next scheduled repeat)" : "Task reopened");
      }
      refresh();
    } catch (rawErr) {
      const err = rawErr;
      if (isConnectivityError(err)) {
        setOffline(true);
        enqueueAction({ kind: "reopen_task", taskId, payload });
        toast("Saved offline \u2014 will reopen when reconnected");
        render();
      } else {
        if (btnEl) {
          btnEl.classList.add("is-done");
          btnEl.setAttribute("aria-pressed", "true");
        }
        toast(`Error: ${err.message}`);
      }
    }
  }
  async function clearBlocker(depId) {
    const payload = buildDependencyResolvePayload({ status: "satisfied", satisfiedBy: app.activeUser });
    try {
      const res = await api(
        `/api/dependencies/${encodeURIComponent(depId)}/resolve`,
        {
          method: "POST",
          body: JSON.stringify(payload)
        }
      );
      toast(res.task_now_actionable ? "Blocker cleared \u2014 task is now Next Action!" : "Blocker cleared");
      refresh();
    } catch (rawErr) {
      const err = rawErr;
      if (isConnectivityError(err)) {
        setOffline(true);
        enqueueAction({ kind: "resolve_dep", depId, payload });
        toast("Saved offline \u2014 will clear blocker when reconnected");
        render();
      } else {
        toast(`Error: ${err.message}`);
      }
    }
  }
  async function moveProject(projectId, newScope) {
    const payload = buildProjectMovePayload({ newScope, cascadeTasks: "none", actor: app.activeUser });
    try {
      await api(`/api/projects/${encodeURIComponent(projectId)}/move`, {
        method: "POST",
        body: JSON.stringify(payload)
      });
      toast(`Moved project to ${newScope}`);
      refresh();
    } catch (rawErr) {
      const err = rawErr;
      if (isConnectivityError(err)) {
        setOffline(true);
        enqueueAction({ kind: "move_project", projectId, payload });
        toast("Saved offline \u2014 will move project when reconnected");
        render();
      } else {
        toast(`Error: ${err.message}`);
      }
    }
  }
  function handleProjectStatusChange(projectId, newStatus, selectEl2) {
    if (newStatus === "completed") {
      const openCount = (app.stateCache.allTasks || []).filter(
        (t) => t.project_id === projectId && (t.status === "todo" || t.status === "in_progress" || t.status === "on_hold")
      ).length;
      if (openCount > 0) {
        const proj = (app.stateCache.projects || []).find((p) => p.id === projectId);
        detailState.pendingConfirmAction = {
          type: "complete_project",
          projectId,
          selectEl: selectEl2,
          prevStatus: proj ? proj.status : "active"
        };
        const titleEl = byId("confirm-title");
        titleEl.textContent = "Complete Project?";
        titleEl.style.color = "var(--text)";
        byId("confirm-message").textContent = `"${proj ? proj.title : projectId}" still has ${openCount} open task(s).`;
        const cascadeWrap = byId("confirm-cascade-wrap");
        const cascadeBox = inputEl("confirm-cascade");
        cascadeBox.checked = false;
        if (cascadeWrap.lastChild) {
          cascadeWrap.lastChild.textContent = ` Also mark its ${openCount} open task(s) Done`;
        }
        cascadeWrap.style.display = "flex";
        const btn = document.querySelector("#confirm-modal .danger-solid-btn");
        if (btn) {
          btn.textContent = "Complete Project";
          btn.style.background = "var(--accent)";
        }
        byId("confirm-modal").classList.add("open");
        return;
      }
    }
    updateProjectField(projectId, { status: newStatus });
  }
  async function updateProjectField(projectId, fields) {
    const payload = { ...fields, actor: app.activeUser };
    try {
      await api(`/api/projects/${encodeURIComponent(projectId)}`, {
        method: "PATCH",
        body: JSON.stringify(payload)
      });
      toast("Project updated");
      refresh();
    } catch (rawErr) {
      const err = rawErr;
      if (isConnectivityError(err)) {
        setOffline(true);
        enqueueAction({ kind: "update_project", projectId, payload });
        toast("Saved offline \u2014 will update project when reconnected");
        render();
      } else {
        toast(`Error: ${err.message}`);
      }
    }
  }

  // src/household/static/ui/ts/delegated-actions.ts
  var installed = false;
  function numAttr(el, key) {
    return Number.parseInt(el.dataset[key] || "", 10);
  }
  function handleActionClick(el, e) {
    const action = el.dataset.action;
    if (!action) return;
    if (el.hasAttribute("data-prevent")) e.preventDefault();
    if (el.hasAttribute("data-stop")) e.stopPropagation();
    switch (action) {
      case "set-active-user":
        setActiveUser(el.dataset.member || "");
        return;
      case "run-toast-action":
        runToastAction();
        return;
      case "set-help-tab":
        setHelpTab(el.dataset.slug || "walkthroughs");
        return;
      case "open-help-sheet":
        openHelpSheet(el.dataset.slug || "walkthroughs");
        return;
      case "open-detail":
        openDetailModal(
          el.dataset.kind || "task",
          el.dataset.id || ""
        );
        return;
      case "open-project-tasks":
        openProjectTasks(el.dataset.id || "");
        return;
      case "open-downstream":
        openDownstreamFromCard(el.dataset.id || "");
        return;
      case "quick-waive-blocker":
        quickWaiveBlocker(el.dataset.id || "");
        return;
      case "open-tag-view":
        openTagView(el.dataset.tag || "");
        return;
      case "toggle-tag-filter":
        toggleTagFilter(el.dataset.tag || "");
        return;
      case "remove-tag-filter":
        removeTagFilter(el.dataset.tag || "");
        return;
      case "remove-project-filter":
        removeProjectFilter();
        return;
      case "set-scope-filter":
        setScopeFilter(el.dataset.scope || null);
        return;
      case "remove-scope-filter":
        removeScopeFilter();
        return;
      case "toggle-filter-show-later":
        toggleFilterShowLater();
        return;
      case "toggle-show-completed-projects":
        toggleShowCompletedProjects();
        return;
      case "open-cleanup-empty-projects":
        openCleanupEmptyProjectsConfirm(el.dataset.ids || "");
        return;
      case "complete-task":
        completeTask(el.dataset.id || "", el);
        return;
      case "reopen-task":
        reopenTask(el.dataset.id || "", el);
        return;
      case "set-manual-presence":
        setManualPresence(el.dataset.slug || "", el.dataset.present === "true");
        return;
      case "load-notifications":
        loadNotificationsSheet(el.dataset.more === "true");
        return;
      case "load-activity":
        loadActivitySheet(el.dataset.more === "true");
        return;
      case "restore-from-trash":
        restoreFromTrash(
          el.dataset.kind || "task",
          el.dataset.id || ""
        );
        return;
      case "purge-from-trash":
        purgeFromTrash(
          el.dataset.kind || "task",
          el.dataset.id || ""
        );
        return;
      case "apply-quick-add-tag":
        applyQuickAddTagSuggestion(el.dataset.tag || "");
        return;
      case "remove-detail-tag":
        removeDetailTag(el.dataset.tag || "");
        return;
      case "toggle-checklist-item":
        toggleChecklistItem(numAttr(el, "idx"));
        return;
      case "start-edit-checklist-item":
        startEditChecklistItem(numAttr(el, "idx"));
        return;
      case "move-checklist-item":
        moveChecklistItem(numAttr(el, "idx"), numAttr(el, "delta"));
        return;
      case "remove-checklist-item":
        removeChecklistItem(numAttr(el, "idx"));
        return;
      case "edit-email-blocker-query":
        editEmailBlockerQuery(el.dataset.id || "");
        return;
      case "test-email-blocker-query":
        testEmailBlockerQuery(el.dataset.query || "");
        return;
      case "open-clear-blocker-confirm":
        openClearBlockerConfirm(
          el.dataset.id || "",
          el.dataset.depType || "",
          el.dataset.desc || ""
        );
        return;
      case "remove-pending-blocker":
        removePendingBlocker(numAttr(el, "idx"));
        return;
      case "quick-create-blocker-task":
        quickCreateBlockerTask();
        return;
      case "select-blocker-task":
        selectBlockerTask(el.dataset.id || "", el.dataset.title || "");
        return;
      default:
        return;
    }
  }
  function initDelegatedActions() {
    if (installed) return;
    installed = true;
    document.addEventListener("click", (e) => {
      const target = e.target;
      const el = target?.closest("[data-action]");
      if (!el) return;
      handleActionClick(el, e);
    });
    document.addEventListener("change", (e) => {
      const target = e.target;
      const el = target?.closest("[data-change-action]");
      if (!el) return;
      if (el.dataset.changeAction === "toggle-checklist-item") {
        toggleChecklistItem(numAttr(el, "idx"));
      }
    });
    document.addEventListener("mousedown", (e) => {
      const target = e.target;
      const el = target?.closest("[data-mousedown-action]");
      if (!el) return;
      const act = el.dataset.mousedownAction;
      if (act === "prevent") {
        e.preventDefault();
      } else if (act === "add-detail-tag") {
        e.preventDefault();
        addDetailTag(el.dataset.tag || "");
        const inp = maybeInputEl("d-tag-input");
        if (inp) {
          inp.value = "";
          inp.focus();
        }
      }
    });
    document.addEventListener("keydown", (e) => {
      const target = e.target;
      const el = target?.closest("[data-keydown-action]");
      if (!el) return;
      const act = el.dataset.keydownAction;
      if (act === "open-detail" && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        if (el.hasAttribute("data-stop")) e.stopPropagation();
        openDetailModal(
          el.dataset.kind || "task",
          el.dataset.id || ""
        );
      } else if (act === "checklist-edit-key") {
        handleChecklistEditKey(e, numAttr(el, "idx"));
      }
    });
    document.addEventListener("focusout", (e) => {
      const target = e.target;
      const el = target?.closest("[data-blur-action]");
      if (!el) return;
      if (el.dataset.blurAction === "commit-checklist-edit") {
        commitChecklistEdit(numAttr(el, "idx"));
      }
    });
  }

  // src/household/static/ui/ts/main.ts
  var WINDOW_HANDLERS = {
    // Navigation, tabs & filters
    setTab,
    toggleFilterBar,
    onFilterInput,
    handleFilterInputKeydown,
    toggleFilterBlocked,
    toggleFilterDone,
    toggleFilterUpcoming,
    removeUpcomingFilter,
    toggleFilterShowLater,
    toggleFilterIncludeDone,
    toggleShowCompletedProjects,
    removeProjectFilter,
    removeTagFilter,
    clearAllFilters,
    openProjectTasks,
    openTagView,
    toggleTagFilter,
    // Task & project actions
    completeTask,
    reopenTask,
    quickWaiveBlocker,
    moveProject,
    handleProjectStatusChange,
    openDownstreamFromCard,
    // Inline quick-add
    renderQuickAddTagPicker,
    hideQuickAddTagPicker,
    applyQuickAddTagSuggestion,
    handleQuickAddKeydown,
    submitInlineQuickAdd,
    // Detail modal & tabs
    openAddModal,
    openDetailModal,
    openProjectFromTaskDetail,
    openTasksFromProjectModal,
    closeDetailModal,
    submitDetailForm,
    syncUnifiedKind,
    onDetailProjectChange,
    onDetailProjectTypeChange,
    setDetailDeferQuick,
    setBlockerDateQuick,
    onDetailDueChange,
    onToggleAlsoDue,
    onDetailDeferChange,
    onDetailRemindChange,
    copyDeferToDue,
    setDetailPriority,
    setDetailScopeTouched,
    setDetailTab,
    updateDetailTabBadges,
    toggleNotesEdit,
    toggleRepeatBox,
    undoLastRepeatCompletion,
    openDeleteConfirm,
    openExplodeChecklistConfirm,
    openClearBlockerConfirm,
    closeDeleteConfirm,
    confirmDelete,
    confirmSecondary,
    // Tags & checklist & blockers inside detail modal
    addDetailTag,
    removeDetailTag,
    handleTagInputKeydown,
    renderTagSuggestions,
    hideTagSuggestions,
    addChecklistItem,
    toggleChecklistItem,
    toggleChecklistOrdered,
    removeChecklistItem,
    clearCheckedItems,
    startEditChecklistItem,
    handleChecklistEditKey,
    commitChecklistEdit,
    moveChecklistItem,
    setBlockerType,
    renderBlockerTaskPicker,
    onBlockerTaskSearchInput,
    quickCreateBlockerTask,
    selectBlockerTask,
    submitAddBlocker,
    removePendingBlocker,
    testEmailBlockerQuery,
    editEmailBlockerQuery,
    toggleDownstreamPanel,
    askOpenClawForEmailBlocker,
    openCleanupEmptyProjectsConfirm,
    // Agent chat & sync
    submitAuthLogin,
    logoutAuth,
    openChatSheet,
    closeChatSheet,
    clearChatDisplay,
    sendAgentMessage,
    handleChatKeydown,
    autoGrow,
    retryAgentQueue,
    clearAgentQueue,
    syncAndRefresh,
    reloadApp,
    runToastAction,
    // Preferences, activity, trash, alerts
    openPrefsModal,
    closePrefsModal,
    openQrModal,
    closeQrModal,
    copyQrUrl,
    openHelpSheet,
    backToPrefsFromHelp,
    closeHelpSheet,
    setHelpTab,
    setActiveUser,
    setCompactMode,
    setTheme,
    setMode,
    setPersonalOnly,
    setPrefsTab,
    togglePersonalOnly,
    togglePlaceShowAll,
    setManualPresence,
    setShowIds,
    saveDigestPrefs,
    handleAlertsClick,
    disableAlerts,
    openActivitySheet,
    closeActivitySheet,
    setActivityFilter,
    loadActivitySheet,
    openNotificationsSheet,
    closeNotificationsSheet,
    loadNotificationsSheet,
    openTrashSheet,
    closeTrashSheet,
    restoreFromTrash,
    purgeFromTrash,
    emptyTrashFromUI
  };
  Object.assign(window, WINDOW_HANDLERS);
  initDelegatedActions();
  boot();
})();
