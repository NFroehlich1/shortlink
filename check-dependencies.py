"""Check resolved Maven packages against a local OSV database after a verified build."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

PROJECT = Path(__file__).resolve().parent
# The clean and verify lifecycle plus the plugin that prepares this inventory.
BUILD_PLUGINS = {
    "maven-clean-plugin", "maven-compiler-plugin", "maven-dependency-plugin",
    "maven-jar-plugin", "maven-resources-plugin", "maven-surefire-plugin",
    "spring-boot-maven-plugin",
}


def maven_report(directory, goal, *options):
    report = directory / goal
    subprocess.run(["./mvnw", "-B", "-q", "-o", "dependency:" + goal,
                    "-DoutputFile=" + str(report), *options], cwd=PROJECT, check=True)
    return report.read_text()


def dependencies(node):
    for child in node.get("children", []):
        package = child["groupId"], child["artifactId"], child["version"]
        yield package, child["scope"]
        yield from dependencies(child)


def plugin_dependencies(directory):
    report = maven_report(directory, "resolve-plugins",
                          "-DincludeArtifactIds=" + ",".join(sorted(BUILD_PLUGINS)))
    packages = set()
    for line in report.splitlines():
        if ":jar:" in line:
            group, name, _, version = line.strip().split(":")
            packages.add((group, name, version))
    missing = BUILD_PLUGINS - {name for _, name, _ in packages}
    if missing:
        sys.exit("Incomplete plugin inventory. Missing " + ", ".join(sorted(missing)))
    return packages


def packaged_libraries():
    artifacts = list((PROJECT / "target").glob("*.jar"))
    if len(artifacts) != 1:
        sys.exit("Run ./mvnw clean verify first. Expected one application JAR.")
    with ZipFile(artifacts[0]) as jar:
        libraries = {Path(path).name for path in jar.namelist()
                     if path.startswith("BOOT-INF/lib/") and path.endswith(".jar")}
    if not libraries:
        sys.exit("No packaged libraries found. Check the Spring Boot build.")
    return libraries


def check_packaging(runtime, plugins):
    # Only the matching Spring Boot plugin may add its jar mode tools.
    tools = {("org.springframework.boot", "spring-boot-jarmode-tools", version)
             for group, name, version in plugins
             if group == "org.springframework.boot" and name == "spring-boot-maven-plugin"}
    known = {f"{name}-{version}.jar" for _, name, version in runtime | tools}
    libraries = packaged_libraries()
    unknown = libraries - known
    if unknown:
        sys.exit("Unaccounted packaged libraries: " + ", ".join(sorted(unknown)))
    print(f"Accounted for {len(libraries)} packaged libraries.")
    return tools


def component(group, name, version):
    return {"type": "library", "group": group, "name": name, "version": version,
            "purl": f"pkg:maven/{group}/{name}@{version}"}


def check_dependencies(directory):
    tree = maven_report(directory, "tree", "-DoutputType=json")
    artifacts = list(dependencies(json.loads(tree)))
    plugins = plugin_dependencies(directory)
    runtime = {package for package, scope in artifacts if scope in ("compile", "runtime")}
    tools = check_packaging(runtime, plugins)
    inventory = {package for package, _ in artifacts} | plugins | tools
    report = directory / "dependencies.cdx.json"
    report.write_text(json.dumps({
        "bomFormat": "CycloneDX", "specVersion": "1.5", "version": 1,
        "components": [component(*package) for package in sorted(inventory)],
    }))
    print(f"Checking {len(inventory)} distinct Maven packages with OSV offline.", flush=True)
    return subprocess.run(["osv-scanner", "scan", "source", "--offline", "-L", str(report)]).returncode


if __name__ == "__main__":
    if not shutil.which("osv-scanner"):
        sys.exit("Install OSV-Scanner v2 and follow the offline check in README.md.")
    if not os.environ.get("OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY"):
        sys.exit("Select a current offline database as described in README.md.")
    with TemporaryDirectory() as work:
        sys.exit(check_dependencies(Path(work)))
