plugins { java }
repositories { mavenCentral() }
dependencies { testImplementation("org.testng:testng:7.12.0") }
tasks.test { useTestNG() }
