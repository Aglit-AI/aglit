name := "aglit-ai-sdk-scala"
organization := "com.aglit-ai"
version := "0.1.1"
licenses := Seq("Apache-2.0" -> url("https://www.apache.org/licenses/LICENSE-2.0"))
scalaVersion := "2.13.14"

unmanagedSourceDirectories in Compile ++= Seq(
  baseDirectory.value / "generated" / "desktop" / "src" / "main" / "scala",
  baseDirectory.value / "generated" / "tools" / "src" / "main" / "scala"
)

publishMavenStyle := true
