require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "rn-seismo"
  s.version      = package["version"]
  s.summary      = "UI-thread frame timing and process memory probe for Seismo."
  s.homepage     = "https://github.com/vishaal2002/rn-seismo"
  s.license      = package["license"]
  s.authors      = "Seismo contributors"
  s.platforms    = { :ios => min_ios_version_supported }
  s.source       = { :path => "." }
  s.source_files = "ios/**/*.{h,m,mm}"

  s.dependency "React-Core"
end
