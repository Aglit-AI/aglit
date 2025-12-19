name := "aglit-ai-sdk-scala"
organization := "com.aglit-ai"
version := "0.1.1"
scalaVersion := "2.13.14"

unmanagedSourceDirectories in Compile ++= Seq(
  baseDirectory.value / "generated" / "desktop" / "src" / "main" / "scala",
  baseDirectory.value / "generated" / "tools" / "src" / "main" / "scala"
)

publishMavenStyle := true
