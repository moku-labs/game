// ASTC encoder through ImageIO: enc <in.png> <out.astc> <4|8>
import Foundation
import ImageIO
import CoreGraphics
let a = CommandLine.arguments
let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: a[1]) as CFURL, nil)!
let img = CGImageSourceCreateImageAtIndex(src, 0, nil)!
let dst = CGImageDestinationCreateWithURL(URL(fileURLWithPath: a[2]) as CFURL, "org.khronos.astc" as CFString, 1, nil)!
let block = a[3] == "8" ? 0x88 : 0x44
let opts: [CFString: Any] = [kCGImagePropertyASTCBlockSize: block, kCGImageDestinationLossyCompressionQuality: 1.0]
CGImageDestinationAddImage(dst, img, opts as CFDictionary)
print(CGImageDestinationFinalize(dst))
