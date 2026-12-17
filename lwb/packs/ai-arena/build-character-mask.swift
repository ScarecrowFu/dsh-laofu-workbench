import Foundation
import Vision
import AppKit
import ImageIO
import UniformTypeIdentifiers

guard CommandLine.arguments.count > 2 else { exit(2) }
let input = CommandLine.arguments[1]
let output = CommandLine.arguments[2]
guard let image = NSImage(contentsOfFile: input),
      let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { exit(3) }
let request = VNGeneratePersonSegmentationRequest()
request.qualityLevel = .accurate
request.outputPixelFormat = kCVPixelFormatType_OneComponent8
let handler = VNImageRequestHandler(cgImage: cg, options: [:])
try handler.perform([request])
guard let observation = request.results?.first as? VNPixelBufferObservation else { exit(4) }
let ci = CIImage(cvPixelBuffer: observation.pixelBuffer)
let context = CIContext()
guard let maskCG = context.createCGImage(ci, from: ci.extent) else { exit(5) }
guard let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: output) as CFURL, UTType.png.identifier as CFString, 1, nil) else { exit(6) }
CGImageDestinationAddImage(dest, maskCG, nil)
CGImageDestinationFinalize(dest)
print("mask \(maskCG.width)x\(maskCG.height)")