// The playground was here until 0.62.2. Links to it that people have shared still work: the files are in them, or a sample or an address.
function forward() {
  if (location.hash.startsWith("#s=") || /[?&](?:url|sample|view|op)=/.test(location.search)) location.replace(`playground/${location.search}${location.hash}`);
}
forward();
addEventListener("hashchange", forward); // a link pasted into a tab that has the homepage open
