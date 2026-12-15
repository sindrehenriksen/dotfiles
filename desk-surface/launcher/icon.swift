// The launcher's app icon, drawn for every size macOS asks of an .icns:
// a dark rounded square ("squircle") in the window's own background colour,
// on Apple's icon grid (an 824 pt body on a 1024 pt canvas, a soft shadow
// under it), with the desk's layout in the theme's accent colour: the stage,
// one tall panel, beside a column of three cards.
//
//   swift launcher/icon.swift <out.iconset>
//
// make-app.sh runs it, then `iconutil -c icns` on the folder. CoreGraphics
// and ImageIO only: nothing to install.
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let background = CGColor(srgbRed: 0x15 / 255.0, green: 0x18 / 255.0, blue: 0x1d / 255.0, alpha: 1)  // style.css --bg
let edge = CGColor(srgbRed: 0x33 / 255.0, green: 0x3a / 255.0, blue: 0x42 / 255.0, alpha: 1)  // --line
let accent = CGColor(srgbRed: 0x83 / 255.0, green: 0xa5 / 255.0, blue: 0x98 / 255.0, alpha: 1)  // --stage
let accentDim = CGColor(srgbRed: 0x83 / 255.0, green: 0xa5 / 255.0, blue: 0x98 / 255.0, alpha: 0.6)

// A superellipse, |x/a|^n + |y/b|^n = 1, the continuous-corner shape macOS
// icons have, which a rounded rectangle's circular corners only approach.
func squircle(_ r: CGRect, n: Double = 5) -> CGPath {
  let p = CGMutablePath()
  let steps = 720
  for i in 0..<steps {
    let t = Double(i) / Double(steps) * 2 * Double.pi
    let c = cos(t), s = sin(t)
    let x = r.midX + r.width / 2 * CGFloat(copysign(pow(abs(c), 2 / n), c))
    let y = r.midY + r.height / 2 * CGFloat(copysign(pow(abs(s), 2 / n), s))
    if i == 0 { p.move(to: CGPoint(x: x, y: y)) } else { p.addLine(to: CGPoint(x: x, y: y)) }
  }
  p.closeSubpath()
  return p
}

func draw(_ px: Int) -> CGImage {
  let ctx = CGContext(
    data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  let k = CGFloat(px) / 1024
  ctx.scaleBy(x: k, y: k)
  let body = CGRect(x: 100, y: 100, width: 824, height: 824)
  let shape = squircle(body)
  // The shadow only where it has pixels to show in.
  if px >= 64 {
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -10), blur: 20, color: CGColor(gray: 0, alpha: 0.45))
    ctx.addPath(shape)
    ctx.setFillColor(background)
    ctx.fillPath()
    ctx.restoreGState()
  }
  ctx.addPath(shape)
  ctx.setFillColor(background)
  ctx.fillPath()
  // A hairline edge, so the dark body reads on a dark Dock or menu.
  ctx.addPath(shape)
  ctx.setStrokeColor(edge)
  ctx.setLineWidth(max(6, 1.5 / k))
  ctx.strokePath()
  // The mark: the stage on the left, the cards on the right, top to bottom.
  let top: CGFloat = 762, bottom: CGFloat = 262, gap: CGFloat = 42
  let radius: CGFloat = 34
  let stage = CGRect(x: 236, y: bottom, width: 300, height: top - bottom)
  ctx.addPath(CGPath(roundedRect: stage, cornerWidth: radius, cornerHeight: radius, transform: nil))
  ctx.setFillColor(accent)
  ctx.fillPath()
  let h = (top - bottom - 2 * gap) / 3
  for i in 0..<3 {
    let card = CGRect(x: stage.maxX + gap, y: bottom + CGFloat(i) * (h + gap), width: 788 - stage.maxX - gap, height: h)
    ctx.addPath(CGPath(roundedRect: card, cornerWidth: radius * 0.8, cornerHeight: radius * 0.8, transform: nil))
    ctx.setFillColor(accentDim)
    ctx.fillPath()
  }
  return ctx.makeImage()!
}

guard CommandLine.arguments.count == 2 else {
  FileHandle.standardError.write("usage: swift icon.swift <out.iconset>\n".data(using: .utf8)!)
  exit(2)
}
let out = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
for size in [16, 32, 128, 256, 512] {
  for scale in [1, 2] {
    let name = scale == 1 ? "icon_\(size)x\(size).png" : "icon_\(size)x\(size)@2x.png"
    let url = out.appendingPathComponent(name) as CFURL
    guard let dest = CGImageDestinationCreateWithURL(url, UTType.png.identifier as CFString, 1, nil) else { exit(1) }
    CGImageDestinationAddImage(dest, draw(size * scale), nil)
    guard CGImageDestinationFinalize(dest) else { exit(1) }
  }
}
