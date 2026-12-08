import subprocess

p = subprocess.Popen(
    ["python3", "-u", "/content/run_robustness.py"],
    stdout=open("/content/run.log", "w"),
    stderr=subprocess.STDOUT,
    start_new_session=True,
)
print("STARTED_PID", p.pid, flush=True)
